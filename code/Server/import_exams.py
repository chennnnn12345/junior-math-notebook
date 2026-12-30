"""Import the supplied Zhejiang provincial and city exams, preserving source formulas and figures."""
import argparse
import csv
import hashlib
from html import escape
from io import BytesIO
import json
from pathlib import Path, PurePosixPath
import re
import sqlite3
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED

from lxml import etree as xml
from PIL import Image

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parents[1]
BANK = ROOT.parent / 'DateBase' / 'exam_bank'
CITY_IDS = {'杭州': 'hz', '宁波': 'nb', '金华': 'jh'}
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
M = '{http://schemas.openxmlformats.org/officeDocument/2006/math}'
R = '{http://schemas.openxmlformats.org/officeDocument/2006/relationships}'
MML = '{http://www.w3.org/1998/Math/MathML}'
NUMBER = re.compile(r'^(\d{1,2})[.．、]\s*')
SECTION = re.compile(r'^[一二三]、')
SOLUTION = re.compile(r'【(?:解析|分析|详解|解答)】')
SOURCE_NOTES = {
    (2024, 3): '原卷解析的最后一行有数字笔误，201370000 = 2.0137 × 10⁸，答案 D 正确。',
    (2024, 4): '原卷解析 D 项的“同底数幂相乘”应为“同底数幂相除”，底数不变，指数相减。',
}
PARSE = xml.XMLParser(resolve_entities=False, no_network=True, remove_comments=True)


def name(element):
    return xml.QName(element).localname


def text(element):
    return ''.join(e.text or '' for e in element.iter(W + 't')).strip()


def math_markup(element):
    """Serialize only the MathML namespace and its presentation attributes."""
    tag = name(element)
    if not element.tag.startswith(MML) or tag in {'annotation-xml', 'annotation', 'maction'}:
        raise ValueError(f'Unexpected MathML element: {tag}')
    safe = {'display', 'mathvariant', 'stretchy', 'fence', 'form', 'separator',
            'accent', 'accentunder', 'linethickness', 'columnalign', 'rowalign',
            'rowspacing', 'columnspacing', 'lspace', 'rspace', 'width', 'height', 'depth',
            'displaystyle', 'scriptlevel', 'open', 'close', 'separators', 'notation'}
    attrs = ''.join(f' {k}="{escape(v, quote=True)}"' for k, v in element.attrib.items() if k in safe)
    if tag == 'math':
        attrs += ' xmlns="http://www.w3.org/1998/Math/MathML"'
    content = escape(element.text or '') + ''.join(math_markup(child) + escape(child.tail or '') for child in element)
    return f'<{tag}{attrs}>{content}</{tag}>'


def render_wmf(doc):
    entries = [path for path in doc.namelist() if path.startswith('word/media/') and path.endswith('.wmf')]
    if not entries:
        return {}
    with TemporaryDirectory(prefix='exam-wmf-') as directory:
        files = {entry: Path(directory) / f'{index}.wmf' for index, entry in enumerate(entries)}
        for entry, target in files.items():
            target.write_bytes(doc.read(entry))
        subprocess.run(['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
                        str(ROOT / 'render_exam_wmf.ps1'), '-Directory', directory], check=True)
        return {entry: target.with_suffix('.png').read_bytes() for entry, target in files.items()}


class Source:
    def __init__(self, doc, transform, assets):
        self.doc = doc
        self.transform = transform
        self.assets = assets
        self.images = {}
        self.wmf = render_wmf(doc)
        relationships = xml.fromstring(doc.read('word/_rels/document.xml.rels'), PARSE)
        self.targets = {r.get('Id'): r.get('Target') for r in relationships if r.get('Type', '').endswith('/image')}

    def image(self, element):
        rid = next((e.get(R + 'embed') or e.get(R + 'id') for e in element.iter()
                    if name(e) in {'blip', 'imagedata'}), None)
        target = self.targets.get(rid, '')
        path = PurePosixPath('word') / target
        if not path.is_relative_to(PurePosixPath('word/media')) or '..' in path.parts:
            raise ValueError(f'Image relationship is missing or invalid: {rid}')
        if rid not in self.images:
            data = self.wmf.get(str(path))
            if data is None:
                data = self.doc.read(str(path))
            with Image.open(BytesIO(data)) as image:
                if image.format in ('PNG', 'JPEG'):
                    suffix = {'PNG': 'png', 'JPEG': 'jpg'}[image.format]
                else:
                    raise ValueError(f'Unsupported source image: {path} ({image.format})')
                dimensions = image.size
            key = hashlib.sha256(data).hexdigest()[:24] + '.' + suffix
            self.assets[key] = data
            self.images[rid] = key, dimensions
        key, (w, h) = self.images[rid]
        extent = next((e for e in element.iter() if name(e) == 'extent' and e.get('cx')), None)
        shape = next((e for e in element.iter() if name(e) == 'shape' and e.get('style')), None)
        if extent is not None:
            w, h = [int(extent.get(a)) / 9525 for a in ('cx', 'cy')]
        elif shape is not None:
            style = shape.get('style')
            width = re.search(r'\bwidth:\s*([\d.]+)pt', style)
            height = re.search(r'\bheight:\s*([\d.]+)pt', style)
            if width and height:
                w, h = (float(d.group(1)) * 4 / 3 for d in (width, height))
        return (f'<img class="exam-asset" src="/api/exams/assets/{key}" '
                f'width="{max(1, round(w))}" height="{max(1, round(h))}" '
                'alt="原卷公式或附图" loading="lazy">')

    def inline(self, element):
        tag = name(element)
        if element.tag in {W + 't', M + 't'}:
            return escape(element.text or '')
        if tag in {'br', 'cr'}:
            return '<br>'
        if tag == 'tab':
            return '　'
        if element.tag == M + 'oMath':
            return math_markup(self.transform(element).getroot())
        if tag in {'object', 'drawing', 'pict'}:
            return self.image(element)
        if tag == 'AlternateContent':
            return self.inline(element[0]) if len(element) else ''
        if tag in {'pPr', 'rPr', 'lastRenderedPageBreak', 'del', 'delText'}:
            return ''
        content = ''.join(self.inline(child) for child in element)
        align = element.find(f'{W}rPr/{W}vertAlign') if tag == 'r' else None
        if align is not None and align.get(W + 'val') in {'superscript', 'subscript'}:
            script = 'sup' if align.get(W + 'val') == 'superscript' else 'sub'
            return f'<{script}>{content}</{script}>'
        return content

    def block(self, element):
        if element.tag == W + 'p':
            content = self.inline(element)
            return f'<p>{content}</p>' if content.strip() else ''
        if element.tag != W + 'tbl':
            raise ValueError(f'Unsupported document block: {name(element)}')
        rows, merged = [], {}
        for row in element.findall(W + 'tr'):
            cells, column, active = [], 0, {}
            for node in row.findall(W + 'tc'):
                span = node.find(f'{W}tcPr/{W}gridSpan')
                width = int(span.get(W + 'val')) if span is not None else 1
                merge = node.find(f'{W}tcPr/{W}vMerge')
                if merge is not None and merge.get(W + 'val') != 'restart' and column in merged:
                    cell = merged[column]
                    cell['rows'] += 1
                    active[column] = cell
                else:
                    cell = {'rows': 1, 'cols': width, 'content': ''.join(self.block(c) for c in node if c.tag in {W + 'p', W + 'tbl'})}
                    cells.append(cell)
                    if merge is not None:
                        active[column] = cell
                column += width
            rows.append(cells)
            merged = active
        body = ''.join('<tr>' + ''.join(f'<td colspan="{c["cols"]}" rowspan="{c["rows"]}">{c["content"]}</td>' for c in row) + '</tr>' for row in rows)
        return f'<table><tbody>{body}</tbody></table>'


def kind(number):
    # Zhejiang format is 10 multiple-choice, 6 fill-in and 8 written responses.
    if number <= 10:
        return '选择题'
    if number <= 16:
        return '填空题'
    return '解答题'


def questions_for(path, year, region, transform, assets, tags, vocab):
    with ZipFile(path) as doc:
        source = Source(doc, transform, assets)
        body = xml.fromstring(doc.read('word/document.xml'), PARSE).find(W + 'body')
        questions, number, started = [], 0, False
        for block in body:
            if block.tag not in {W + 'p', W + 'tbl'}:
                continue
            line = text(block) if block.tag == W + 'p' else ''
            if SECTION.match(line):
                started = True
                continue
            match = NUMBER.match(line)
            if started and match and int(match[1]) == number + 1:
                number += 1
                questions.append([block])
            elif questions:
                questions[-1].append(block)
        if set(tags) != set(range(1, len(questions) + 1)):
            raise ValueError(f'{path.name}: source numbering does not match label rows')
        city = '' if region == '浙江省' else CITY_IDS[region] + '-'
        paper = f'{year} 年{region}中考数学'
        for n, blocks in enumerate(questions, 1):
            label = tags[n]
            primary = label['primary']
            related = [c for c in label['related'].split(',') if c]
            if len(related) > 2 or len(set(related)) != len(related) or primary in related:
                raise ValueError(f'{year} question {n}: invalid related tags')
            metadata = vocab[primary]
            sections = {'stem': [], 'answer': [], 'explanation': []}
            original_tags, current = [], 'stem'
            for block in blocks:
                line = text(block) if block.tag == W + 'p' else ''
                if line.startswith('【答案】') and current == 'stem':
                    current = 'answer'
                elif line.startswith('【知识点】'):
                    original_tags.append(line.removeprefix('【知识点】'))
                    continue
                elif current != 'stem' and SOLUTION.match(line):
                    current = 'explanation'
                sections[current].append(source.block(block))
            parts = {k: '\n'.join(v).strip() for k, v in sections.items()}
            if not all(parts.values()):
                raise ValueError(f'{year} question {n}: missing sections {[k for k in parts if not parts[k]]}')
            yield {
                'id': f'zj-{year}-{city}{n:02}', 'year': year, 'number': n, 'title': label['title'],
                'paper': paper, 'skill': label['skill'], 'domain': metadata['领域'], 'source': path.name, 'type': kind(n),
                'primary': {'code': primary, 'name': metadata['知识点']},
                'topic': metadata['主题'],
                'related': [{'code': code, 'name': vocab[code]['知识点']} for code in related],
                'sourceTags': original_tags, 'sourceNote': SOURCE_NOTES.get((year, n)), **parts,
            }


def write_catalog(database, questions, assets, vocab):
    """Publish one consistent revision of the imported papers and their annotations."""
    with sqlite3.connect(database.resolve().as_uri() + '?mode=rw', uri=True) as db:
        db.execute('PRAGMA foreign_keys=ON')
        db.execute('BEGIN IMMEDIATE')
        if '具体考法' not in {row[1] for row in db.execute('PRAGMA table_info(题目知识点)')}:
            db.execute('ALTER TABLE 题目知识点 ADD COLUMN 具体考法 TEXT')
        for code, row in vocab.items():
            chapter, = db.execute('SELECT 单元ID FROM 单元 WHERE 领域=? AND 单元名=?',
                                  (row['领域'], row['主题'])).fetchone()
            db.execute('INSERT INTO 知识点 VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT(知识点编码) DO NOTHING',
                       (code, row['知识点'], chapter, row['判定说明'], row['年级'], row['浙教版章节'],
                        row['星级(临时)'], row['常考题型'], row['词表版本']))
        db.executemany('INSERT INTO 题图资源 VALUES (?,?,?) ON CONFLICT(文件名) DO NOTHING',
                       ((key, 'image/png' if key.endswith('.png') else 'image/jpeg', data)
                        for key, data in assets.items()))
        for q in questions:
            db.execute('INSERT INTO 试卷(年份,试卷名,来源文件) VALUES(?,?,?) ON CONFLICT(来源文件) DO NOTHING',
                       (q['year'], q['paper'], q['source']))
            paper_id, = db.execute('SELECT 试卷ID FROM 试卷 WHERE 来源文件=?', (q['source'],)).fetchone()
            # Version 1 belongs to the source importer. Later edited versions remain independent.
            db.execute("""INSERT INTO 题目 (题目ID,版本,试卷ID,题号,标题,题型,原题库主题,题干HTML,
                          答案HTML,解析HTML,原卷标签JSON,原卷备注,词表外主标签) VALUES (?,1,?,?,?,?,?,?,?,?,?,?,NULL)
                          ON CONFLICT(题目ID,版本) DO UPDATE SET 标题=excluded.标题,题型=excluded.题型,
                          原题库主题=excluded.原题库主题,题干HTML=excluded.题干HTML,答案HTML=excluded.答案HTML,
                          解析HTML=excluded.解析HTML,原卷标签JSON=excluded.原卷标签JSON,原卷备注=excluded.原卷备注,
                          词表外主标签=NULL""",
                       (q['id'], paper_id, q['number'], q['title'], q['type'], q['topic'], q['stem'], q['answer'],
                        q['explanation'], json.dumps(q['sourceTags'], ensure_ascii=False), q['sourceNote']))
            db.execute('DELETE FROM 题目知识点 WHERE 题目ID=? AND 题目版本=1', (q['id'],))
            labels = [(q['id'], q['primary']['code'], '主知识点', q['skill'])]
            labels.extend((q['id'], t['code'], f'关联知识点{i}', None) for i, t in enumerate(q['related'], 1))
            db.executemany('INSERT INTO 题目知识点(题目ID,题目版本,知识点编码,标注位置,具体考法) VALUES (?,1,?,?,?)', labels)
            db.execute('DELETE FROM 题目配图 WHERE 题目ID=? AND 题目版本=1', (q['id'],))
            images = set(re.findall(r'/api/exams/assets/([a-f0-9]+[.](?:jpg|png))', q['stem'] + q['answer'] + q['explanation']))
            db.executemany('INSERT INTO 题目配图 VALUES (?,1,?)', ((q['id'], image) for image in images))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--math-xsl', type=Path, default=Path(r'C:\Program Files\Microsoft Office\root\Office16\OMML2MML.XSL'))
    args = parser.parse_args()
    transform = xml.XSLT(xml.parse(str(args.math_xsl), PARSE), access_control=xml.XSLTAccessControl.DENY_ALL)
    with (BANK / 'tags.tsv').open(encoding='utf-8', newline='') as file:
        papers = {}
        for row in csv.DictReader(file, delimiter='\t'):
            tags = papers.setdefault((int(row['year']), row['region']), {})
            n = int(row['number'])
            if n in tags or not row['skill'].strip():
                raise ValueError(f'Invalid label row: {row}')
            tags[n] = row
    with (PROJECT / '知识点体系' / '知识点词表_v0.csv').open(encoding='utf-8-sig', newline='') as file:
        vocab = {row['编码']: row for row in csv.DictReader(file)}
    assets, all_questions = {}, []
    for (year, region), tags in papers.items():
        path = PROJECT / '中考试卷' / f'{year}年-{region}-中考数学-解析.docx'
        all_questions.extend(questions_for(path, year, region, transform, assets, tags, vocab))
    write_catalog(BANK.parent / '题目关系.db', all_questions, assets, vocab)
    with ZipFile(BANK / 'assets.zip', 'w', compression=ZIP_DEFLATED) as out:
        for key, data in sorted(assets.items()):
            out.writestr(key, data)
    (BANK / 'questions.json').write_text(json.dumps(all_questions, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'Imported {len(all_questions)} questions and {len(assets)} unique image assets.')


if __name__ == '__main__':
    main()
