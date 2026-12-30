'use strict';

const crypto = require('crypto');
const { practiceCounts, recordPractice, forgetPractice } = require('./classroom-practice');
const random = bytes => crypto.randomBytes(bytes).toString('hex');
const week = 7 * 24 * 3600 * 1000;

function reject(message, status = 400) {
  throw Object.assign(new Error(message), { classroomStatus: status });
}

function field(value, limit, label) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) {
    reject('请填写' + label + '，最多 ' + limit + ' 字。');
  }
  return value.trim();
}

// All reads and writes in one request belong to the same storage transaction.
async function classroom(store, actor, input, now = Date.now()) {
  const { role, action } = input;
  if (!['teacher', 'student'].includes(role)) reject('请选择班级身份。');
  const teacher = role === 'teacher';
  const linkKey = 'link-' + actor;
  const link = teacher ? null : await store.get(linkKey);
  let owner = teacher ? actor : link?.owner;
  let invite;
  if (!teacher && ['previewInvite', 'join'].includes(action)) {
    const code = field(input.code, 12, '班级邀请码').toUpperCase();
    if (!/^[0-9A-F]{12}$/.test(code)) reject('请输入完整的 12 位邀请码。');
    invite = await store.get('invite-' + code);
    if (!invite || invite.expires <= now) reject('邀请码无效或已过期，请向教师索取新码。', 410);
    owner = invite.owner;
    if (owner === actor) reject('不能加入自己创建的班级。');
    if (link && link.owner !== owner) reject('请先退出当前班级。', 409);
  }
  const roomKey = 'class-' + owner;
  let room = owner ? await store.get(roomKey) : null;
  let member = room?.members.find(item => item.user === actor);
  let selected = input.taskId;
  if (invite && (!room || room.code !== input.code.trim().toUpperCase())) reject('班级邀请已失效。', 410);
  if (invite && action === 'previewInvite') return { className: room.name };

  if (action === 'recordPractice') {
    if (teacher) reject('只有学生可以记录作答。', 403);
    if (!member) return { recorded: false };
    if (!await recordPractice(store, owner, member.id, input)) reject('作答结果格式有误。');
    return { recorded: true };
  }

  if (action === 'readGraph' || action === 'writeGraph') {
    if (action === 'writeGraph' && !teacher) reject('只有本班老师可以编辑班级导图。', 403);
    if (!room || (!teacher && !member)) {
      if (action === 'writeGraph') reject('请先创建班级。', 409);
      return { classGraph: null };
    }
    const key = 'graph-' + owner;
    const graph = await store.get(key) || { version: '', chapters: [], points: [] };
    if (action === 'readGraph') {
      const classGraph = { name: room.name, ...graph };
      if (teacher) classGraph.practice = await practiceCounts(store, owner, room.members);
      return { classGraph };
    }
    if (input.version !== graph.version) reject('导图已更新，请刷新后重试。', 409);
    const { change } = input;
    if (!['chapters', 'points'].includes(change?.section) || !change.row) reject('导图修改格式有误。');
    const rows = graph[change.section];
    const id = change.section === 'chapters' ? 'id' : 'code';
    const index = rows.findIndex(row => row[id] === change.row[id]);
    if (index < 0) rows.push(change.row);
    else rows[index] = change.row;
    graph.version = random(16);
    await store.put(key, graph);
    return { ok: true };
  }

  async function issueInvite() {
    const code = random(6).toUpperCase();
    if (await store.get('invite-' + code)) reject('生成邀请码时发生冲突，请重试。', 409);
    if (room.code) await store.remove('invite-' + room.code);
    room.code = code;
    room.expires = now + week;
    await store.put('invite-' + code, { owner, expires: room.expires });
  }

  if (teacher && action === 'create') {
    const name = field(input.name, 40, '班级名称');
    if (!room) {
      room = { name, members: [], tasks: [] };
      await issueInvite();
      await store.put(roomKey, room);
    }
  } else if (!teacher && action === 'join') {
    if (!member) {
      if (room.members.length >= 100) reject('该班名册已满。', 409);
      member = { user: actor, id: random(8), name: field(input.name, 24, '班内姓名'), note: '' };
      room.members.push(member);
      await store.put(linkKey, { owner });
      await store.put(roomKey, room);
    }
  } else if (action !== 'view') {
    if (!room || (!teacher && (!member || input.memberId !== member.id))) reject('班级关联已变更，请刷新。', 409);
    if (teacher && action === 'rotate') {
      if (input.code === room.code) {
        await issueInvite();
        await store.put(roomKey, room);
      }
    } else if (teacher && action === 'publish') {
      if (typeof input.requestId !== 'string' || !/^[0-9a-f]{16,48}$/.test(input.requestId)) reject('发布编号无效。');
      const title = field(input.title, 60, '任务标题');
      const body = field(input.body, 500, '任务要求');
      selected = input.requestId;
      if (!room.tasks.some(t => t.id === selected)) {
        room.tasks.unshift({ id: selected, title });
        await store.put('task-' + owner + '-' + selected, { body, answers: {} });
        await store.put(roomKey, room);
      }
    } else if (!teacher && action === 'share') {
      member.note = input.note === '' ? '' : field(input.note, 200, '想分享的难点');
      await store.put(roomKey, room);
    } else if (!teacher && (action === 'shareSummary' || action === 'revokeSummary')) {
      member.snapshot = action === 'revokeSummary' ? null : { ...input.snapshot, sharedAt: now };
      await store.put(roomKey, room);
    } else if ((!teacher && action === 'leave') || (teacher && action === 'remove')) {
      const leaving = teacher ? room.members.find(item => item.id === input.memberId) : member;
      if (!leaving) reject('该学生已离开班级，请刷新。', 409);
      room.members = room.members.filter(item => item.id !== leaving.id);
      await store.put(roomKey, room);
      await store.remove('link-' + leaving.user);
      await forgetPractice(store, owner, leaving.id);
      if (!teacher) return { room: null };
    } else if (action === 'revision' || (!teacher && action === 'submit') || (teacher && action === 'feedback')) {
      if (!room.tasks.some(t => t.id === selected)) reject('请选择本班任务。', 404);
      const key = 'task-' + owner + '-' + selected;
      const task = await store.get(key);
      const pupil = teacher ? room.members.find(item => item.id === input.memberId) : member;
      if (!pupil) reject('该学生已离开班级，请刷新。', 409);
      const previous = task.answers[pupil.id];
      const revisionKey = number => key + '-member-' + pupil.id + '-revision-' + number;
      if (action === 'revision') {
        const n = input.number;
        if (!Number.isSafeInteger(n) || n < 1 || n >= (previous?.number || 1)) reject('没有这次历史作答。', 404);
        const revision = await store.get(revisionKey(n));
        if (!revision) reject('没有这次历史作答。', 404);
        return { revision };
      }
      if (teacher) {
        if (!previous || previous.version !== input.version) reject('作答已变化，请刷新后批阅。', 409);
        const feedback = field(input.feedback, 350, '教师反馈');
        if (previous.feedback !== feedback) {
          if ((previous.feedbackVersion || '') !== (input.feedbackVersion || '')) reject('另一端已更新这份反馈，请刷新核对。', 409);
          Object.assign(previous, { feedback, feedbackVersion: random(8), reviewedAt: now });
        }
      } else {
        const body = field(input.answer, 500, '作答');
        if (previous?.answer !== body) {
          if ((previous?.version || '') !== input.version) reject('作答已变化，请刷新。', 409);
          const number = previous ? (previous.number || 1) + 1 : 1;
          if (previous) await store.put(revisionKey(number - 1), {
            number: number - 1, answer: previous.answer, feedback: previous.feedback,
            submittedAt: previous.submittedAt || null, reviewedAt: previous.reviewedAt || null
          });
          task.answers[pupil.id] = { number, answer: body, feedback: '', version: random(8), submittedAt: now };
        }
      }
      await store.put(key, task);
    } else reject('此身份不能执行该操作。', 403);
  }

  if (!room || (!teacher && !member)) return { room: null };
  const descriptor = selected ? room.tasks.find(t => t.id === selected) : room.tasks[0];
  if (selected && !descriptor) reject('找不到本班任务。', 404);
  const task = descriptor ? await store.get('task-' + owner + '-' + descriptor.id) : null;
  const info = { name: room.name, tasks: room.tasks, task: task ? { ...descriptor, body: task.body } : null };
  const visibleMember = item => ({
    id: item.id, name: item.name, note: item.note, snapshot: item.snapshot || null, submission: task?.answers[item.id] || null
  });
  if (teacher) {
    const members = room.members.map(visibleMember);
    const topics = new Map();
    for (const person of members) {
      for (const topic of person.snapshot?.topics || []) topics.set(topic.name, (topics.get(topic.name) || 0) + 1);
    }
    const sharedTopics = Array.from(topics, ([name, pupils]) => ({ name, pupils }))
      .sort((a, b) => b.pupils - a.pupils || a.name.localeCompare(b.name, 'zh')).slice(0, 3);
    Object.assign(info, { code: room.code, expires: room.expires, members, sharedTopics });
  }
  else info.me = visibleMember(member);
  return { room: info };
}

module.exports = { classroom };
