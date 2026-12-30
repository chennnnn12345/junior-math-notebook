const { mistakes } = require('../../data/demo');

Page({
  data: {
    topics: ['全部', '函数', '几何', '方程与不等式'],
    topic: '全部',
    keyword: '',
    visibleMistakes: mistakes
  },

  search(event) {
    this.updateList(this.data.topic, event.detail.value);
  },

  changeTopic(event) {
    this.updateList(event.currentTarget.dataset.topic, this.data.keyword);
  },

  updateList(topic, keyword) {
    const query = keyword.trim().toLowerCase();
    const visibleMistakes = mistakes.filter((item) => {
      const matchesTopic = topic === '全部' || item.topic === topic;
      const searchText = [item.title, item.knowledge, item.topic].join(' ').toLowerCase();
      return matchesTopic && searchText.includes(query);
    });
    this.setData({ topic, keyword, visibleMistakes });
  }
});
