const { mistakes } = require('../../data/demo');

Page({
  data: { mistake: null },

  onLoad(options) {
    const mistake = mistakes.find((item) => item.id === options.id);
    if (mistake) this.setData({ mistake });
  }
});
