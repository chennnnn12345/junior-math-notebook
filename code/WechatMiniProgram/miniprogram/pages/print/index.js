const { mistakes } = require('../../data/demo');

const defaultSelection = mistakes.slice(0, 2).map((item) => item.id);

function getPrintChoices(selectedIds) {
  return mistakes.map((item) => ({
    id: item.id,
    title: item.title,
    knowledge: item.knowledge,
    checked: selectedIds.includes(item.id)
  }));
}

Page({
  data: {
    mistakes: getPrintChoices(defaultSelection),
    selectedCount: defaultSelection.length,
    withAnswers: true,
    withSpace: true
  },

  selectMistakes(event) {
    const selectedIds = event.detail.value;
    this.setData({
      mistakes: getPrintChoices(selectedIds),
      selectedCount: selectedIds.length
    });
  },

  changeSetting(event) {
    const setting = event.currentTarget.dataset.setting;
    this.setData({ [setting]: event.detail.value });
  },

  showExportNotice() {
    wx.showToast({ title: 'PDF 导出待接入', icon: 'none' });
  }
});
