(function () {
  'use strict';

  // Keep the stylesheet in the print document. A blank popup can block local HTTP subresources.
  var stylesheet = `
@page {
  size: A4 portrait;
  margin: 14mm 16mm 16mm;

  @bottom-right {
    content: counter(page) " / " counter(pages);
    color: #404040;
    font: 9pt "Microsoft YaHei", sans-serif;
  }
}

* { box-sizing: border-box; }
body {
  margin: 0;
  color: #161616;
  font: 11pt/1.55 "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif;
}
h1, h2, h3, p { margin: 0; }
h1 { font-size: 21pt; line-height: 1.25; }
h2 {
  margin: 0 0 2mm;
  border-bottom: 1pt solid #333;
  padding-bottom: 1.5mm;
  font-size: 13pt;
  break-after: avoid-page;
}
h3 {
  display: flex;
  align-items: baseline;
  gap: 3mm;
  margin-bottom: 1mm;
  font-size: 11pt;
  break-after: avoid-page;
}
h3 small { color: #454545; font-size: 9pt; font-weight: normal; }
section + section { margin-top: 5mm; }
.document-header { margin-bottom: 6mm; break-inside: avoid-page; break-after: avoid-page; }
.details { display: flex; flex-wrap: wrap; gap: 2mm 8mm; margin-top: 3mm; font-size: 10pt; }
.question { padding: 2mm 0; break-inside: avoid-page; }
.text { white-space: pre-wrap; overflow-wrap: anywhere; orphans: 2; widows: 2; }
.text + .text, .status { margin-top: 1mm; }
.status { color: #454545; font-size: 10pt; }
.figures {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(65mm, 1fr));
  justify-items: start;
  align-items: center;
  gap: 3mm;
  margin: 3mm 0;
}
.figures img { display: block; max-width: 100%; max-height: 54mm; object-fit: contain; break-inside: avoid-page; }
.ocr-table { margin: 2mm 0; border-collapse: collapse; table-layout: fixed; max-width: 100%; }
.ocr-table td, .ocr-table th { border: 0.5pt solid #606060; padding: 1mm 2mm; }
.practice-stem { display: grid; grid-template-columns: 10mm minmax(0, 1fr); align-items: baseline; }
.practice-stem h3 { margin: 0; }
.choices { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.6mm 4mm; list-style: none; margin: 1mm 0 0 10mm; padding: 0; }
.writing { margin-top: 0.5mm; break-inside: avoid-page; }
.writing div { height: 7mm; border-bottom: 0.5pt solid #a8a8a8; }
.solutions { break-before: page; font-size: 10pt; line-height: 1.45; }
.answer { padding: 1.5mm 0; }
.answer + .answer { border-top: 0.5pt solid #c4c4c4; }
.answer h3 { margin-bottom: 0.5mm; font-size: 10pt; }
.answer .text + .text { margin-top: 0.4mm; }

@media screen {
  body { background: #eceff1; }
  .toolbar {
    position: sticky;
    top: 0;
    z-index: 1;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px max(16px, calc((100% - 210mm) / 2));
    background: #fff;
    border-bottom: 1px solid #ccd2d8;
    color: #404040;
    font-size: 10pt;
  }
  .toolbar button {
    padding: 8px 14px;
    border: 0;
    border-radius: 4px;
    background: #234486;
    color: white;
    font: inherit;
    cursor: pointer;
  }
  .toolbar button:disabled { opacity: 0.55; cursor: wait; }
  main { width: min(100%, 210mm); margin: 16px auto; padding: 14mm 16mm 16mm; background: white; }
  main:empty { display: none; }
  .solutions { margin-top: 10mm; }
  .figures { grid-template-columns: repeat(auto-fit, minmax(min(65mm, 100%), 1fr)); }
  @media (max-width: 600px) {
    main { padding: 8mm 5mm; }
  }
}

@media print {
  .toolbar { display: none; }
  .solutions { margin-top: 0; }
}
`;

  function questionText(content, esc) {
    var originalNumber = /^\s*\d{1,3}[.．、]\s+/;
    // Older OCR records can have only the combined text. Keep that text if the blocks cannot reconstruct it.
    var blocks = content.blocks.filter(function (block) { return block.text && block.text.trim(); });
    var combined = blocks.map(function (block) { return block.text.trim(); }).join('\n\n');
    if (combined !== content.text.trim() || !blocks.some(function (block) { return block.type === 'table'; })) {
      return '<div class="text">' + esc(content.text.replace(originalNumber, '')) + '</div>';
    }
    return blocks.map(function (block, index) {
      if (block.type === 'table') {
        // Copy the recognized cells as text from an inert template.
        var template = document.createElement('template');
        template.innerHTML = block.text;
        var table = template.content.querySelector('table');
        if (table && table.rows.length) {
          return '<table class="ocr-table"><tbody>' + Array.from(table.rows, function (row) {
            return '<tr>' + Array.from(row.cells, function (cell) {
              var tag = cell.tagName === 'TH' ? 'th' : 'td';
              return '<' + tag + ' colspan="' + cell.colSpan + '" rowspan="' + cell.rowSpan +
                '" class="text">' + esc(cell.textContent) + '</' + tag + '>';
            }).join('') + '</tr>';
          }).join('') + '</tbody></table>';
        }
      }
      var text = block.text.trim();
      return '<div class="text">' + esc(index === 0 ? text.replace(originalNumber, '') : text) + '</div>';
    }).join('');
  }

  function openDocument(popup, title) {
    var doc = popup.document;
    doc.open();
    doc.write('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' + title + '</title>' +
      '<style>' + stylesheet + '</style></head><body>' +
      '<div class="toolbar"><span id="print-status" role="status">正在准备题干和附图…</span>' +
      '<button type="button" disabled>打印 / 保存 PDF</button></div><main id="print-document"></main></body></html>');
    doc.close();
    doc.querySelector('button').addEventListener('click', function () { popup.print(); });
    return doc;
  }

  async function render(popup, mistakes, options, esc, kpName) {
    var title = '初中数学错题练习';
    var doc = openDocument(popup, title);
    var contents = await Promise.all(mistakes.map(function (mistake) {
      if (mistake.isLocalPhoto) return PhotoPage.printContent(mistake.id);
      var text = mistake.ocr || mistake.title;
      return {text: text, blocks: [], figures: [], missingFigure: /如图|如[上下]图|见图/.test(text)};
    }));
    if (popup.closed) return false;
    var variants = options.variant ? mistakes.flatMap(function (mistake, index) {
      return mistake.variants.map(function (question, number) {
        return {number: (index + 1) + '.' + (number + 1), question: question};
      });
    }) : [];

    var questions = mistakes.map(function (mistake, index) {
      var content = contents[index];
      var hasText = content.text && content.text.trim();
      var meta = [mistake.isLocalPhoto ? '' : mistake.chapter, mistake.kp && kpName(mistake.kp)].filter(Boolean);
      var figures = content.figures.map(function (canvas, imageIndex) {
        return '<img src="' + canvas.toDataURL('image/png') + '" alt="题目附图 ' + (imageIndex + 1) + '">';
      }).join('');
      return '<article class="question"><h3><span>第 ' + (index + 1) + ' 题</span>' +
        (meta.length ? '<small>' + esc(meta.join(' · ')) + '</small>' : '') + '</h3>' +
        (hasText ? questionText(content, esc) :
          '<p class="status">题干尚未识别，请在错题详情中完成识别后重新导出。</p>') +
        (figures ? '<div class="figures">' + figures + '</div>' : '') +
        (content.missingFigure ? '<p class="status">未能提取题目附图，请在错题详情中核对。</p>' : '') +
        (hasText ? '<div class="writing" aria-hidden="true"><div></div><div></div></div>' : '') + '</article>';
    }).join('');

    var practice = variants.map(function (item) {
      var question = item.question;
      var choices = (question.options || []).map(function (option, index) {
        return '<li class="text">' + String.fromCharCode(65 + index) + '. ' + esc(option) + '</li>';
      }).join('');
      return '<article class="question"><div class="practice-stem"><h3>' + item.number + '</h3>' +
        '<div class="text">' + esc(question.stem) + '</div></div>' + (choices ? '<ul class="choices">' + choices + '</ul>' : '') +
        '<div class="writing" aria-hidden="true"><div></div></div></article>';
    }).join('');

    function field(label, value) {
      return value != null && value !== '' ? '<p class="text"><b>' + label + '</b> ' + esc(value) + '</p>' : '';
    }
    function solution(number, details) {
      return details ? '<article class="question answer"><h3>' + number + '</h3>' + details + '</article>' : '';
    }

    var answers = '';
    if (options.analysis) {
      answers = mistakes.map(function (mistake, index) {
        return solution('第 ' + (index + 1) + ' 题', field('参考答案', mistake.correctAnswer) +
          field('原作答', mistake.studentAnswer) + field('解题过程', mistake.steps) +
          field('教师批改', mistake.teacherFeedback) + field('错因', mistake.reason) + field('解析', mistake.analysis));
      }).join('') + variants.map(function (item) {
        var question = item.question;
        var answer = question.type === 'choice' && question.options && question.options[question.answer] != null ?
          String.fromCharCode(65 + Number(question.answer)) + '. ' + question.options[question.answer] : question.answer;
        return solution('变式 ' + item.number, field('参考答案', answer) + field('解析', question.analysis));
      }).join('');
    }

    var main = doc.getElementById('print-document');
    main.innerHTML = '<header class="document-header"><h1>' + title + '</h1>' +
      '<p class="details"><span>姓名 __________________</span><span>日期 ' +
      new Date().toLocaleDateString('zh-CN') + '</span><span>错题 ' + mistakes.length + ' 道' +
      (variants.length ? ' · 变式 ' + variants.length + ' 道' : '') + '</span></p></header>' +
      '<section><h2>错题重做</h2>' + questions + '</section>' +
      (practice ? '<section><h2>变式练习</h2>' + practice + '</section>' : '') +
      (answers ? '<section class="solutions"><h2>答案与错题回顾</h2>' + answers + '</section>' : '');
    main.querySelectorAll('.text').forEach(PhotoPage.renderMath);
    await Promise.all(Array.from(main.querySelectorAll('img'), function (image) { return image.decode(); }));
    if (popup.closed) return false;
    doc.getElementById('print-status').textContent = 'A4 纵向 · 在打印窗口中选择打印机或另存为 PDF';
    doc.querySelector('button').disabled = false;
    return true;
  }

  window.MistakePrint = {render: render};
})();
