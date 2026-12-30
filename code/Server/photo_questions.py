"""Use OCR lines as anchors so question recognition preserves the source text."""

import re


FIGURES = {'image', 'chart', 'figure', 'table'}
QUESTION_NUMBER = re.compile(r'^\s*(?:#{1,6}\s+)?(?:第\s*[0-9一二三四五六七八九十]+\s*题\s*[:：.]?|[0-9]{1,3}[.．、](?![0-9]))\s*')
ROLE_FIELDS = {'steps': 'steps', 'answer': 'answer', 'teacher': 'teacherFeedback',
               'uncertain': 'uncertainText', 'reference': 'referenceText'}
MARKER = re.compile(
    r'(?P<teacher>(?:教师|老师)(?:评语|批改|批注|点评|订正)?|批注|评语|扣分原因)'
    r'|(?P<answer>我的(?:答案|作答)|学生(?:答案|作答)|最终答案|(?<![\u4e00-\u9fff])答)'
    r'|(?P<steps>解题过程|学生解答|我的解答|解答过程|(?<![\u4e00-\u9fff])解)'
    r'|(?P<reference>参考答案|标准答案|答案解析|例题解析|参考解答|解析|答案)')
LABEL = re.compile(r'【?(?:' + MARKER.pattern + r')(?:】\s*[:：]?|\s*[:：])\s*')
OPTION = re.compile(r'^\s*[(（]?[A-DＡ-Ｄ][)）.．、]\s*\S')
CONCLUSION = re.compile(r'^\s*(?:[①-⑳]|[（(]\d+[)）])?\s*(?:\${1,2}\s*)?(?:∴|\\therefore\b|所以|综上(?:所述)?|故|最终结果|答案为)\s*[，,:：]?\s*')
MARK = re.compile(r'[√✓✔✗✘×]+|[-−扣]\s*\d+\s*分')


def conclusion_value(line, stem):
    """Extract an explicit written conclusion, without calculating a missing answer."""
    cue = CONCLUSION.match(line)
    if not cue:
        return ''
    value = line[cue.end():].strip().replace('$', '').strip(' 。；;,，')
    value = re.sub(r'^(?:共计|一共|共|合计|总计|总共)\s*', '', value)
    # In an arithmetic chain only the last result is the answer. Keep the whole
    # equation in the work, and keep variable assignments (including lists) intact.
    left, equal, right = value.rpartition('=')
    if equal and not re.search(r'[,，;；]', left) and re.fullmatch(r'[\d\s.+−\-×÷*/()]+', left):
        value = right.strip()
    # Only expand a handwritten storage abbreviation if the question defines it.
    if re.search(r'(?<![A-Za-z])TB(?![A-Za-z])', stem, re.I) and not re.search(r'(?<![A-Za-z])T(?![A-Za-z])', stem):
        value = re.sub(r'(?<=\d)\s*T(?:B)?$', ' TB', value)
    return value


def suggested_roles(result, units):
    """Only accept references to exact OCR substrings, never text invented by a model."""
    roles = {}
    parts = result.get('parts', [])
    if not isinstance(parts, list):
        return roles
    for part in parts:
        if not isinstance(part, dict):
            continue
        n, role = part.get('line'), part.get('role')
        if type(n) is not int or not 1 <= n <= len(units) or role not in (*ROLE_FIELDS, 'stem'):
            continue
        line = units[n - 1][1].strip()
        quote = part.get('quote', line)
        if not isinstance(quote, str) or not quote.strip() or line.count(quote.strip()) != 1:
            continue
        start = line.index(quote.strip())
        roles.setdefault(n, []).append((start, start + len(quote.strip()), role))
    return roles


def fragments(text, suggestions):
    # Explicit labels also handle OCR merging the question, work and comments onto one line.
    spans = sorted(suggestions)
    if any(left[1] > right[0] for left, right in zip(spans, spans[1:])):
        yield text, 'uncertain', False
        return
    labels = list(LABEL.finditer(text))
    cuts = {0, len(text)}
    for label in labels:
        cuts.update([label.start(), label.end()])
    for start, end, role in spans:
        cuts.update([start, end])
    interval = sorted(cuts)
    label = None
    for start, end in zip(interval, interval[1:]):
        marker = next((m for m in labels if m.start() <= start < m.end()), None)
        if marker:
            label = marker.lastgroup
            if not text[end:].strip():
                yield '', label, True
            continue
        role = next((r for a, b, r in spans if a <= start < b), None)
        # A printed key or explicit teacher comment must never become a student answer.
        if label in ('teacher', 'reference'):
            role = label
        elif role is None:
            role = label or ('stem' if spans or labels else None)
        yield text[start:end].strip(), role, bool(label)


def separate(units, blocks, begin, end, roles, *, answer_stem=None):
    fields = {name: [] for name in ROLE_FIELDS.values()}
    regions, original = {}, {}
    continuation = None
    paired = answer_stem is not None
    has_stem = paired
    conclusions = []
    review = False
    for offset in range(begin, end):
        index, raw = units[offset]
        block = blocks[index]
        original.setdefault(index, []).append(raw)
        text, ink = raw.strip(), block.get('ink', '')
        if block['type'] in FIGURES or not text:
            regions.setdefault(index, []).append(raw)
            if text:
                has_stem = True
            continue
        suggestions = roles.get(offset + 1, [])
        # A conclusion can span multiple model-selected fragments, including a
        # trailing unit outside the formula. Take it from the complete OCR line.
        safe_line = not any(r in ('teacher', 'reference', 'uncertain') for _, _, r in suggestions)
        from_student = paired or ink == 'blue' or continuation in ('steps', 'answer') or any(
            role in ('steps', 'answer') for _, _, role in suggestions)
        conclusion = (conclusion_value(text, answer_stem or '') if has_stem and from_student and safe_line
                      and ink not in ('red', 'mixed-red') and not LABEL.search(text)
                      and continuation not in ('reference', 'teacher') else '')
        if conclusion:
            conclusions.append(conclusion)
            fields['steps'].append(text)
            continuation = 'steps'
            continue
        if paired and safe_line and ink not in ('red', 'mixed-red') and not LABEL.search(text) and not MARK.fullmatch(text):
            # The answer sheet is already linked to this problem. A step and
            # its numeric result can overlap; keep the whole equation intact.
            # Splitting it on the model's answer span would leave dangling '$'.
            if continuation not in ('reference', 'teacher') or suggestions:
                fields['steps'].append(text)
                for a, b, role in suggestions:
                    if role == 'answer':
                        fields['answer'].append(text[a:b])
                continuation = 'steps'
                continue
        if ink == 'mixed-red' and not any(role == 'teacher' for _, _, role in suggestions):
            review = True
        for piece, role, labelled in fragments(text, suggestions):
            if not piece:
                if labelled:
                    continuation = role
                continue
            if paired and role == 'stem':
                role = 'steps'
            if not paired and not labelled and (QUESTION_NUMBER.match(piece) or OPTION.match(piece)):
                role = 'stem'
            elif not has_stem and not labelled and role != 'teacher':
                role = 'stem'
            elif ink == 'red' and role not in ('teacher', 'reference') and has_stem:
                # Red printing or a student's red pen is possible. Never score it as student work.
                role = 'uncertain' if labelled or role == 'stem' else 'teacher'
                review = True
            elif role in ('answer', 'steps') and continuation == 'reference' and not labelled:
                role = 'uncertain'
            elif not role:
                if MARK.fullmatch(piece):
                    role = 'teacher'
                elif continuation in ('steps', 'reference', 'teacher') and not re.match(r'^[（(]\d+[)）]', piece):
                    role = continuation
                elif paired:
                    role = 'steps'
                elif ink == 'blue' and has_stem:
                    if re.fullmatch(r'[A-DＡ-Ｄ]|[-+−]?\d+(\.\d+)?', piece):
                        role = 'answer'
                    elif '=' in piece:
                        role = 'steps'
                    else:
                        role = 'uncertain'
                    review = True
                else:
                    role = 'stem'
            if ink.startswith('mixed') and not suggestions and not labelled:
                review = True
            if role == 'stem':
                regions.setdefault(index, []).append(raw if piece == text else piece + '\n')
                has_stem = True
            else:
                fields[ROLE_FIELDS[role]].append(piece)
                if role == 'answer' and labelled:
                    conclusions.append(piece)
            continuation = role
    raw_text = '\n\n'.join(''.join(lines).strip() for lines in original.values() if ''.join(lines).strip())
    clean = [{**blocks[i], 'text': ''.join(lines).strip()} for i, lines in regions.items()]
    stem = '\n\n'.join(block['text'] for block in clean if block['text'])
    if conclusions:
        fields['answer'] = conclusions
    return {'rawText': raw_text, 'text': stem, 'blocks': clean,
            **{key: '\n'.join(values) for key, values in fields.items()},
            'separationNeedsReview': review or bool(fields['uncertainText']) or (not paired and not stem)}


def excerpt(text):
    first_line = next((line.strip() for line in text.splitlines() if line.strip()), '')
    title = QUESTION_NUMBER.sub('', first_line).strip()
    return title[:30] + ('…' if len(title) > 30 else '') if title else '待核对题目'


def boundaries(result, units):
    questions = result.get('questions') if isinstance(result, dict) else None
    if not isinstance(questions, list) or not 1 <= len(questions) <= 99:
        raise ValueError('Invalid question list')
    starts = []
    for question in questions:
        if not isinstance(question, dict):
            raise ValueError('Invalid question')
        line, title = question.get('line'), question.get('title')
        if (type(line) is not int or not 1 <= line <= len(units) or
                (starts and line <= starts[-1][0]) or not units[line - 1][1].strip() or
                not isinstance(title, str) or not title.strip()):
            raise ValueError('Invalid question boundary')
        starts.append((line, ' '.join(title.split())[:36]))
    return starts


def page_units(ocr):
    blocks = ocr.get('blocks') or [{'type': 'text', 'text': ocr['text']}]
    units = []
    for index, block in enumerate(blocks):
        content = block.get('text') or ''
        lines = content.splitlines(keepends=True) if block['type'] not in FIGURES else [content]
        units.extend((index, line) for line in (lines or ['']))
    return blocks, units


def describe_lines(units, blocks, page=None, start=1):
    return [{'line': i, 'type': blocks[index]['type'], 'text': line.rstrip('\r\n'),
             'bbox': blocks[index].get('bbox'), 'ink': blocks[index].get('ink', ''),
             **({'page': page} if page else {})} for i, (index, line) in enumerate(units, start)]


def recognize_pair(question, answer, splitter=None):
    """One user-confirmed question with a separate sheet, keeping both coordinate systems."""
    blocks, units = page_units(question)
    answer_blocks, answer_units = page_units(answer)
    start = len(units)
    title, roles, method = excerpt(question['text']), {}, 'local'
    if splitter:
        try:
            lines = describe_lines(units, blocks, 'question') + describe_lines(answer_units, answer_blocks, 'answer', start+1)
            result = splitter(lines)
            starts = boundaries(result, units + answer_units)
            if len(starts) == 1 and starts[0][0] <= start:
                title = starts[0][1]
            roles = {i-start: spans for i, spans in suggested_roles(result, units + answer_units).items() if i > start}
            method = 'ai'
        except ValueError:
            method = 'fallback'
    work = separate(answer_units, answer_blocks, 0, len(answer_units), roles, answer_stem=question['text'])
    item = {**work, 'number': 1, 'title': title, 'text': question['text'], 'blocks': blocks,
            'rawText': question['text'] + '\n\n【答题纸】\n' + answer['text'],
            'hasFigure': question.get('hasFigure', False), 'paired': True}
    if not item['answer'] and not item['steps']:
        item['separationNeedsReview'] = True
    return {**question, 'questions': [item], 'questionRecognition': method, 'paired': True}


def recognize_questions(ocr, splitter=None):
    blocks, units = page_units(ocr)

    starts = []
    roles = {}
    method = 'local'
    if splitter:
        try:
            lines = describe_lines(units, blocks)
            result = splitter(lines)
            starts = boundaries(result, units)
            roles = suggested_roles(result, units)
            method = 'ai'
        except ValueError:
            method = 'fallback'

    if not starts:
        numbered = [i for i, (index, line) in enumerate(units, 1)
                    if blocks[index]['type'] not in FIGURES and QUESTION_NUMBER.match(line)]
        first = next((i for i, (_, line) in enumerate(units, 1) if line.strip()), 1)
        if len(numbered) >= 2 and numbered[0] == first:
            starts = [(i, '') for i in numbered[:99]]
        else:
            starts = [(first, '')]

    # Keep preamble and figures even if the first question starts on a later line.
    cuts = [0, *(line - 1 for line, _ in starts[1:]), len(units)]
    questions = []
    for number, ((_, title), begin, end) in enumerate(zip(starts, cuts, cuts[1:]), 1):
        parts = separate(units, blocks, begin, end, roles)
        has_figure = any(block['type'] in FIGURES for block in parts['blocks'])
        questions.append({'number': number, 'title': title or excerpt(parts['text']), **parts,
                          'hasFigure': has_figure or (len(starts) == 1 and bool(ocr.get('hasFigure')))})
    return {**ocr, 'questions': questions, 'questionRecognition': method}


def split_question_id(question_id):
    transfer_id, _, number = question_id.partition('-')
    return transfer_id, int(number) if number else 1


def question_ocr(ocr, number):
    if not ocr:
        return None
    questions = ocr.get('questions')
    if questions:
        return next((question for question in questions if question['number'] == number), None)
    return ocr if number == 1 else None
