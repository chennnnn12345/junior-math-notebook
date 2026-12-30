'use strict';

function increment(counts, key, result) {
  const count = counts[key] ||= { right: 0, wrong: 0 };
  if (result > 0) count.right++;
  else count.wrong++;
}

function latest(results, key, result) {
  if (Math.abs(result) > Math.abs(results.get(key) || 0)) results.set(key, result);
}

async function practiceCounts(store, owner, members) {
  const data = await store.get('practice-' + owner);
  const stats = { total: members.length, questions: {}, points: {}, skills: {} };
  for (const member of members) {
    const pointResults = new Map();
    const skillResults = new Map();
    for (const [id, result] of Object.entries(data?.members[member.id] || {})) {
      const { point, skill } = data.tags[id];
      increment(stats.questions, id, result);
      if (point) latest(pointResults, point, result);
      if (point && skill) latest(skillResults, JSON.stringify([point, skill]), result);
    }
    for (const [point, result] of pointResults) increment(stats.points, point, result);
    for (const [skill, result] of skillResults) increment(stats.skills, skill, result);
  }
  return stats;
}

async function recordPractice(store, owner, memberId, input) {
  const { questionId, point, skill, correct, checkedAt } = input;
  if (typeof questionId !== 'string' || !/^zj-20\d{2}-(?:[a-z]{2}-)?\d{2}$/.test(questionId) ||
      (point !== null && (typeof point !== 'string' || !/^KP-\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(point))) ||
      (skill !== null && (typeof skill !== 'string' || !skill || skill.length > 120)) ||
      typeof correct !== 'boolean' || !Number.isSafeInteger(checkedAt) || checkedAt <= 0) {
    return false;
  }
  const key = 'practice-' + owner;
  const data = await store.get(key) || { tags: {}, members: {} };
  const records = data.members[memberId] ||= {};
  if (checkedAt > Math.abs(records[questionId] || 0)) {
    records[questionId] = correct ? checkedAt : -checkedAt;
    data.tags[questionId] = { point, skill };
    await store.put(key, data);
  }
  return true;
}

async function forgetPractice(store, owner, memberId) {
  const key = 'practice-' + owner;
  const data = await store.get(key);
  if (!data?.members[memberId]) return;
  delete data.members[memberId];
  if (Object.keys(data.members).length) await store.put(key, data);
  else await store.remove(key);
}

module.exports = { practiceCounts, recordPractice, forgetPractice };
