const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { classroom } = require('../WechatMiniProgram/cloudfunctions/mathWebAccount/classroom');

function cloudFixture() {
  const filename = path.resolve(__dirname, '../WechatMiniProgram/cloudfunctions/mathWebAccount/index.js');
  const localRequire = createRequire(filename);
  const records = new Map();
  const tickets = new Map();
  const users = new Map();
  let openid = 'teacher-test';
  const appid = 'YOUR_WECHAT_APPID';
  const bridgeKey = 'a'.repeat(40);
  const collections = { math_classrooms: records, math_login_tickets: tickets, math_wechat_users: users };
  function document(rows, id) {
    return {
      async get() { return { data: structuredClone(rows.get(id) ?? null) }; },
      async set({ data }) { rows.set(id, { _id: id, ...structuredClone(data) }); },
      async update({ data }) { Object.assign(rows.get(id), structuredClone(data)); },
      async remove() { rows.delete(id); }
    };
  }
  let transaction = Promise.resolve();
  const db = {
    command: { gt: value => ({ greaterThan: value }), exists: value => ({ exists: value }) },
    collection(name) {
      const rows = collections[name];
      assert.ok(rows);
      return {
        add: async ({data}) => { assert.ok(!rows.has(data._id)); rows.set(data._id, data); },
        doc: id => document(rows, id),
        where(query) {
          const matches = () => [...rows.values()].filter(row => Object.entries(query).every(([key, value]) => {
            if (value && typeof value === 'object' && 'exists' in value) return Object.hasOwn(row, key) === value.exists;
            return value && typeof value === 'object' ? row[key] > value.greaterThan : row[key] === value;
          }));
          return { limit: () => ({ get: async () => ({ data: matches().slice(0, 1) }) }),
            async update({data}) { const rows = matches(); rows.forEach(row => Object.assign(row, data)); return { stats:{ updated:rows.length } }; }
          };
        }
      };
    },
    runTransaction(fn) {
      const run = transaction.then(async () => {
        const staged = new Map();
        const result = await fn({ collection(name) {
          if (!staged.has(name)) staged.set(name, structuredClone(collections[name]));
          return { doc: id => document(staged.get(name), id) };
        } });
        for (const [name, copies] of staged) {
          const rows = collections[name];
          rows.clear();
          copies.forEach((row, id) => rows.set(id, row));
        }
        return result;
      });
      transaction = run.catch(() => {});
      return run;
    }
  };
  const sdk = { init() {}, database: () => db, getWXContext: () => ({ APPID: appid, OPENID: openid }) };
  const exports = {};
  const numbers = [17, 17, 23, 25];
  const resolveModule = name => name === 'wx-server-sdk' ? sdk : name === 'crypto'
    ? { ...crypto, randomInt: max => numbers.length ? numbers.shift() : crypto.randomInt(max) } : localRequire(name);
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    exports, require: resolveModule,
    Buffer, console, process: { env: { MATH_WEB_BRIDGE_KEY: bridgeKey } }
  }, {filename});
  const teacher = crypto.createHash('sha256').update(appid + ':' + openid).digest('hex').slice(0, 32);
  const mini = input => exports.main({ action: 'classroom', input });
  const gateway = async (payload, key = bridgeKey) => {
    const response = await exports.main({ httpMethod: 'POST', headers: { 'X-Math-Bridge-Key': key },
      body: JSON.stringify(payload) });
    return JSON.parse(response.body);
  };
  const miniAccount = {};
  const mobileFile = path.resolve(__dirname, '../WechatMiniProgram/cloudfunctions/mathMiniAccount/index.js');
  vm.runInNewContext(fs.readFileSync(mobileFile, 'utf8'), { exports: miniAccount, require:resolveModule, console }, {filename:mobileFile});
  return { records, tickets, users, teacher, appid, mini, miniAccount, gateway, setOpenid: value => { openid = value; } };
}

const digest = text => crypto.createHash('sha256').update(text).digest('hex');

test('cloud gateway and mini function use the same identity and classroom records', async () => {
  const { records, tickets, users, teacher, appid, mini, miniAccount, gateway, setOpenid } = cloudFixture();
  const proof = crypto.randomBytes(32).toString('hex');
  const web = (input, key) => gateway({ action:'classroom', proof, input }, key);
  assert.deepEqual(await gateway({ action:'health' }), { status:'ready', classroom:'ready' });
  assert.equal(records.size, 0);
  assert.ok((await web({ role:'teacher', action:'view' }, 'invalid')).error);
  assert.ok((await web({ role:'teacher', action:'view' })).error);
  const browserHash = digest('browser');
  const { code } = await gateway({ action:'begin', browserHash });
  assert.equal(code, '000017');
  assert.equal((await gateway({action:'begin', browserHash:digest('second-browser')})).code, '000023');
  const redeem = () => gateway({ action:'redeem', browserHash, code, classroomHash:digest(proof) });
  assert.equal((await redeem()).status, 'pending');
  assert.equal((await miniAccount.main({action:'check',code})).canTeach, true);
  assert.equal((await miniAccount.main({action:'approve',code,role:'admin'})).status, 400);
  const identity = digest(appid + ':teacher-test');
  assert.equal(users.has(identity), false);
  assert.equal((await miniAccount.main({action:'check',code})).canTeach, true);
  const rate = tickets.get('rate-' + teacher);
  assert.equal(rate.checks.length, 3);
  delete rate.revision; // A record created by the previous deployment.
  assert.equal((await miniAccount.main({action:'approve',code,role:'teacher'})).userId, teacher);
  const attempts = await Promise.all(Array.from({length: 14}, () => miniAccount.main({action:'check',code:'999999'})));
  assert.equal(attempts.filter(response => response.status === 404).length, 8);
  assert.equal(attempts.filter(response => response.status === 429).length, 6);
  assert.equal((await miniAccount.main({action:'approve',code})).status, 429);
  assert.equal((await redeem()).role, 'teacher');
  assert.equal(users.get(identity).userId, teacher);
  assert.equal(users.get(identity).role, undefined);
  assert.ok((await web({ role:'student', action:'view' })).error);
  const { room } = await web({ role:'teacher', action:'create', name:'云班级' });
  const { classGraph } = await web({ role:'teacher', action:'readGraph' });
  assert.equal(classGraph.name, '云班级');
  const graphWrite = { role:'teacher', action:'writeGraph', version: classGraph.version,
    change: { section:'chapters', row: { id:-1, name:'云班级复习' } } };
  assert.equal((await mini(graphWrite)).status, 403);
  assert.equal((await web(graphWrite)).ok, true);
  assert.equal((await web(graphWrite)).status, 409);
  assert.equal((await mini({ role:'teacher', action:'view' })).room.code, room.code);
  setOpenid('student-test');
  await mini({ role:'student', action:'join', name:'学生甲', code:room.code });
  const studentView = await mini({ role:'student', action:'view' });
  assert.equal(studentView.room.name, '云班级');
  assert.equal(studentView.room.members, undefined);
  assert.equal((await mini({ role:'student', action:'readGraph' })).status, 403);
  const studentBrowser = digest('student-browser');
  const studentProof = digest('student-proof');
  const studentCode = (await gateway({ action:'begin', browserHash:studentBrowser })).code;
  assert.equal((await miniAccount.main({action:'approve',code:studentCode,role:'student'})).role, 'student');
  await gateway({ action:'redeem', browserHash:studentBrowser, code:studentCode, classroomHash:digest(studentProof) });
  const studentQuery = input => gateway({ action:'classroom', proof:studentProof, input });
  const studentGraph = await studentQuery({ role:'student', action:'readGraph' });
  assert.deepEqual(studentGraph.classGraph.chapters, [{id:-1, name:'云班级复习'}]);
  const deletedPoint = { code:'KP-1.1.01', name:'测试知识点', chapter:1, added:false, deleted:true };
  const removePoint = { ...graphWrite, version:studentGraph.classGraph.version,
    change:{ section:'points', row:deletedPoint } };
  assert.equal((await studentQuery({ ...removePoint, role:'student' })).status, 403);
  assert.equal((await web(removePoint)).ok, true);
  const afterDelete = (await studentQuery({ role:'student', action:'readGraph' })).classGraph;
  assert.deepEqual(afterDelete.points, [deletedPoint]);
  assert.equal((await web(removePoint)).status, 409);
  assert.equal((await web({ ...removePoint, version:afterDelete.version,
    change:{ section:'points', row:{ ...deletedPoint, deleted:false } } })).ok, true);
  assert.equal((await studentQuery({ role:'student', action:'readGraph' })).classGraph.points[0].deleted, false);
  assert.equal((await studentQuery(graphWrite)).error, '当前会话的身份与请求不符。');
  assert.equal((await studentQuery({ ...graphWrite, role:'student' })).status, 403);
  assert.equal((await web({ role:'teacher', action:'view' })).room.members.length, 1);
  assert.equal((await mini({ role:'student', action:'shareSummary', snapshot:{ count:999 } })).status, 400);
  setOpenid('');
  assert.equal((await mini({ role:'teacher', action:'view' })).status, 401);
  await gateway({ action:'revokeClassroom', proof });
  assert.ok((await web({ role:'teacher', action:'view' })).error);
});

test('password and WeChat flows reuse the same account and remember each dismissed prompt', async () => {
  const { gateway, miniAccount, users, tickets, mini, setOpenid } = cloudFixture();
  const browserHash = digest('password-browser');
  const proof = digest('password-proof');
  const classroomHash = digest(proof);
  const password = 'fixture password 42';
  const signUp = { action: 'registerPassword', username: 'New_Student', password, role: 'student', browserHash, classroomHash };
  const registered = await gateway(signUp);
  assert.equal(registered.status, 'authenticated');
  assert.equal((await gateway(signUp)).error, '该账号名已被使用。');
  const account = users.get('account-' + registered.userId);
  assert.ok(account.salt && account.passwordHash && !JSON.stringify(account).includes(password));
  const manage = (action, fields = {}) => gateway({ action, proof, ...fields });
  assert.deepEqual(await manage('accountDetails'), { username: 'new_student', wechatBound: false, prompt: 'bind-wechat' });
  assert.deepEqual(await manage('dismissPrompt'), { ok: true });
  assert.equal((await manage('accountDetails')).prompt, null);
  const { code } = await manage('beginBinding', { browserHash });
  assert.match(code, /^W-[a-f0-9]{32}$/);
  assert.deepEqual(await manage('finishBinding', { code, browserHash }), { status: 'pending' });
  assert.ok((await manage('finishBinding', { code, browserHash: digest('other-browser') })).error);
  assert.equal((await miniAccount.main({ action: 'check', code })).purpose, 'bind');
  assert.equal((await miniAccount.main({ action: 'approve', code })).state, 'approved');
  assert.deepEqual(await manage('finishBinding', { code, browserHash }), { status: 'bound' });
  assert.deepEqual(await manage('finishBinding', { code, browserHash }), { status: 'bound' });
  assert.deepEqual(await manage('accountDetails'), { username: 'new_student', wechatBound: true, prompt: null });

  const wechatSignIn = async (identity, label) => {
    setOpenid(identity);
    const browserHash = digest(label);
    const proof = digest(label + '-proof');
    const { code } = await gateway({ action: 'begin', browserHash });
    assert.equal((await miniAccount.main({ action: 'approve', code })).state, 'approved');
    return { proof, ...await gateway({ action: 'redeem', code, browserHash, classroomHash: digest(proof) }) };
  };
  const linked = await wechatSignIn('teacher-test', 'linked-wechat');
  assert.equal(linked.userId, registered.userId);
  const wechat = await wechatSignIn('returning-user', 'returning-wechat');
  const asWechat = (action, fields = {}) => gateway({ action, proof: wechat.proof, ...fields });
  assert.equal((await asWechat('accountDetails')).prompt, 'set-password');
  await asWechat('dismissPrompt');
  assert.equal((await asWechat('accountDetails')).prompt, null);
  assert.equal((await asWechat('setPassword', { username: 'NEW_STUDENT', password })).error, '该账号名已被使用。');
  assert.equal((await asWechat('setPassword', { username: 'Returning_user', password })).username, 'returning_user');
  const login = { ...signUp, action: 'passwordLogin', username: 'RETURNING_USER', classroomHash: digest('new-session') };
  assert.ok((await gateway({ ...login, password: 'wrong password' })).error);
  assert.equal((await gateway(login)).userId, wechat.userId);
  assert.deepEqual(await manage('revokeClassroom'), { ok: true });
  assert.ok((await manage('accountDetails')).error);

  const unboundProof = digest('unbound-proof');
  const unbound = await gateway({ ...signUp, username: 'another_user', classroomHash: digest(unboundProof) });
  const asUnbound = (action, fields = {}) => gateway({ action, proof: unboundProof, ...fields });
  const conflict = await asUnbound('beginBinding', { browserHash });
  assert.equal((await miniAccount.main({ action: 'approve', code: conflict.code })).state, 'approved');
  assert.match((await asUnbound('finishBinding', { browserHash, code: conflict.code })).error, /已有独立账号/);
  assert.equal(users.get('account-' + unbound.userId).wechatBound, false);
  const expired = await asUnbound('beginBinding', { browserHash });
  tickets.get(digest(expired.code)).expiresAt = Date.now() - 1;
  assert.match((await asUnbound('finishBinding', { browserHash, code: expired.code })).error, /已过期/);

  setOpenid('teacher-test');
  const room = await gateway({ action: 'classroom', proof: digest('teacher-password-proof'), input: { action: 'view', role: 'teacher' } });
  assert.ok(room.error);
  const teacherProof = digest('teacher-password-proof');
  await gateway({ ...signUp, action: 'passwordLogin', role: 'teacher', classroomHash: digest(teacherProof) });
  await gateway({ action: 'classroom', proof: teacherProof, input: { action: 'create', role: 'teacher', name: '绑定后共用班级' } });
  assert.equal((await mini({ action: 'view', role: 'teacher' })).room.name, '绑定后共用班级');
});

test('an expired invitation cannot create a membership', async () => {
  const records = new Map();
  const store = { get: key => records.get(key), put: (key, value) => records.set(key, value), remove: key => records.delete(key) };
  const { room } = await classroom(store, 'teacher', { role:'teacher', action:'create', name:'测试班' }, 1000);
  await assert.rejects(classroom(store, 'student', { role:'student', action:'join', name:'小林', code:room.code }, room.expires),
    error => error.classroomStatus === 410);
  assert.equal((await classroom(store, 'student', { role:'student', action:'view' })).room, null);
});

test('practice heat counts each member once per question, knowledge point and skill', async () => {
  const records = new Map();
  const store = {
    get: key => structuredClone(records.get(key)),
    put: (key, value) => records.set(key, structuredClone(value)),
    remove: key => records.delete(key)
  };
  const as = (actor, role, action, fields = {}) => classroom(store, actor, { role, action, ...fields });
  const { room } = await as('teacher', 'teacher', 'create', { name: '热力图班' });
  for (const student of ['first', 'second', 'third']) {
    await as(student, 'student', 'join', { code: room.code, name: student });
  }
  const point = 'KP-1.1.01';
  const skill = '有理数大小比较';
  const result = (student, id, correct, checkedAt, name = skill) =>
    as(student, 'student', 'recordPractice', { questionId: 'zj-2024-' + id, point, skill: name, correct, checkedAt });
  await result('first', '01', false, 10);
  await result('first', '01', true, 20);
  await result('first', '01', false, 10);
  await result('first', '02', false, 21, '数轴');
  await result('second', '01', true, 22);
  assert.equal((await result('outsider', '01', false, 23)).recorded, false);
  const read = async () => (await as('teacher', 'teacher', 'readGraph')).classGraph.practice;
  const grade = await read();
  assert.equal(grade.total, 3);
  assert.deepEqual(grade.questions['zj-2024-01'], { right: 2, wrong: 0 });
  assert.deepEqual(grade.points[point], { right: 1, wrong: 1 });
  assert.deepEqual(grade.skills[JSON.stringify([point, skill])], { right: 2, wrong: 0 });
  assert.equal(grade.members, undefined);
  assert.equal((await as('first', 'student', 'readGraph')).classGraph.practice, undefined);
  assert.equal((await as('outsider', 'teacher', 'readGraph')).classGraph, null);
  const first = (await as('first', 'student', 'view')).room.me;
  await as('first', 'student', 'leave', { memberId: first.id });
  await as('first', 'student', 'join', { code: room.code, name: 'first' });
  assert.deepEqual((await read()).points[point], { right: 1, wrong: 0 });
});

test('a correction archives the old answer and its final feedback under the active membership', async () => {
  const records = new Map();
  const store = { get: key => structuredClone(records.get(key)), put: (key, value) => records.set(key, structuredClone(value)),
    remove: key => records.delete(key) };
  let now = 100;
  const as = (actor, role, action, data = {}) => classroom(store, actor, {role, action, ...data}, ++now);
  const teacher = (action, data) => as('owner', 'teacher', action, data);
  const student = (action, data) => as('pupil', 'student', action, data);
  const { room } = await teacher('create', {name:'订正班'});
  const {room: joined} = await student('join', {code:room.code, name:'小林'});
  const taskId = '1234567890abcdef';
  const target = {taskId, memberId:joined.me.id};
  await teacher('publish', {requestId:taskId, title:'作业', body:'说明理由'});
  // A pre-upgrade record has no counter, timestamps or feedback version.
  const key = 'task-owner-' + taskId;
  records.get(key).answers[joined.me.id] = {answer:'初稿', feedback:'请补步骤', version:'original'};
  const second = { ...target, version:'original', answer:'第二稿' };
  await student('submit', second);
  const current = (await student('submit', second)).room.me.submission;
  assert.equal(current.number, 2);
  const old = (await student('revision', {...target, number:1})).revision;
  assert.deepEqual(old, { number:1, answer:'初稿', feedback:'请补步骤', submittedAt:null, reviewedAt:null });
  assert.deepEqual((await teacher('revision', {...target, number:1})).revision, old);
  const review = {...target, version:current.version, feedback:'步骤已齐', feedbackVersion:''};
  const reviewed = (await teacher('feedback', review)).room.members[0].submission;
  assert.equal((await teacher('feedback', review)).room.members[0].submission.reviewedAt, reviewed.reviewedAt);
  await assert.rejects(teacher('feedback', {...review, feedback:'旧页的修改'}), e => e.classroomStatus === 409);
  await teacher('feedback', {...review, feedback:'已通过', feedbackVersion:reviewed.feedbackVersion});
  await student('submit', {...target, answer:'第三稿', version:current.version});
  const saved = (await student('revision', {...target, number:2})).revision;
  assert.equal(saved.feedback, '已通过');
  assert.ok(saved.submittedAt < saved.reviewedAt);
  await assert.rejects(student('revision', {...target, number:3}), e => e.classroomStatus === 404);
  await as('other', 'student', 'join', {code:room.code, name:'小周'});
  await assert.rejects(as('other', 'student', 'revision', {...target, number:1}), e => e.classroomStatus === 409);
  await student('leave', target);
  await assert.rejects(teacher('revision', {...target, number:1}), e => e.classroomStatus === 409);
  const rejoined = (await student('join', {code:room.code, name:'小林'})).room.me;
  await assert.rejects(student('revision', {...target, memberId:rejoined.id, number:1}), e => e.classroomStatus === 404);
});
