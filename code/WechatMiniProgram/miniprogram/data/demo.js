const mistakes = [
  {
    id: 'quadratic',
    title: '二次函数的最值',
    topic: '函数',
    knowledge: '二次函数的最值与综合应用',
    status: '待复习',
    tone: 'warm',
    date: '11 月 17 日',
    mark: 'f(x)',
    question: '已知二次函数 y = −x² + 6x − 5，求它的最大值，并写出取得最大值时 x 的值。',
    note: '配方时把常数项的补偿符号写反，导致顶点纵坐标算错。',
    explanation: '配方得 y = −(x − 3)² + 4。当 x = 3 时，y 取得最大值 4。'
  },
  {
    id: 'triangle',
    title: '等腰三角形的底角',
    topic: '几何',
    knowledge: '等腰三角形与等边三角形',
    status: '复习中',
    tone: '',
    date: '11 月 16 日',
    mark: '△',
    question: '在等腰三角形 ABC 中，AB = AC，∠A = 40°，求 ∠B 和 ∠C 的度数。',
    note: '把 40° 当成底角，忽略了等边 AB、AC 的夹角是顶角。',
    explanation: '由 AB = AC 可知 ∠B = ∠C。两底角各为 (180° − 40°) ÷ 2 = 70°。'
  },
  {
    id: 'inequality',
    title: '含负系数的一元一次不等式',
    topic: '方程与不等式',
    knowledge: '一元一次不等式',
    status: '待复习',
    tone: 'warm',
    date: '11 月 15 日',
    mark: 'x ≥',
    question: '解不等式 −3x + 5 ≥ 11。',
    note: '两边同除以负数时，漏掉了不等号变向。',
    explanation: '移项后得到 −3x ≥ 6。两边同除以 −3，得到 x ≤ −2。'
  },
  {
    id: 'linear',
    title: '由两点求一次函数解析式',
    topic: '函数',
    knowledge: '一次函数的图象与性质',
    status: '已掌握',
    tone: 'green',
    date: '11 月 14 日',
    mark: 'y =',
    question: '一次函数 y = kx + b 的图象经过 (0, 2) 和 (2, 6)，求该函数的解析式。',
    note: '把两点的横、纵坐标代入时写颠倒。',
    explanation: '代入 (0, 2) 得 b = 2，再代入 (2, 6) 得 k = 2，所以 y = 2x + 2。'
  }
];

const reviewQuestions = [
  {
    knowledge: mistakes[0].knowledge,
    question: '成本为 40 元的商品，售价 50 元时每月能卖出 500 件。售价每涨 1 元，月销量减少 10 件。售价定为多少时，月利润最大？',
    options: [
      { key: 'A', label: '60 元' },
      { key: 'B', label: '65 元' },
      { key: 'C', label: '70 元' },
      { key: 'D', label: '75 元' }
    ]
  },
  {
    knowledge: mistakes[1].knowledge,
    question: '一个等腰三角形的顶角为 56°，它的一个底角为多少度？',
    options: [
      { key: 'A', label: '56°' },
      { key: 'B', label: '62°' },
      { key: 'C', label: '68°' },
      { key: 'D', label: '124°' }
    ]
  },
  {
    knowledge: mistakes[2].knowledge,
    question: '不等式 −2x + 4 ＜ 10 的解集是下面哪一个？',
    options: [
      { key: 'A', label: 'x ＜ −3' },
      { key: 'B', label: 'x ＞ 3' },
      { key: 'C', label: 'x ＜ 3' },
      { key: 'D', label: 'x ＞ −3' }
    ]
  }
];

module.exports = { mistakes, reviewQuestions };
