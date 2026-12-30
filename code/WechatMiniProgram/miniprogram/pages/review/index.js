const { reviewQuestions } = require('../../data/demo');

Page({
  data: {
    total: reviewQuestions.length,
    questionIndex: 0,
    question: reviewQuestions[0],
    selected: ''
  },

  selectOption(event) {
    this.setData({ selected: event.currentTarget.dataset.option });
  },

  nextQuestion() {
    const questionIndex = (this.data.questionIndex + 1) % this.data.total;
    this.setData({ questionIndex, question: reviewQuestions[questionIndex], selected: '' });
  }
});
