"""Offline coverage for OCR attribution, auto-analysis and manual corrections."""
import hashlib
import json
import tempfile
import time
import unittest

from mistake_analysis import AnalysisError, DeepSeekClassifier
from ocr_engine import ink_hint
from photo_questions import recognize_pair, recognize_questions
from server import TransferError, make_server
from test_server import PNG


def sheet():
    lines = [('1. 解方程 2x+3=11。', ''), ('解：2x=11+3', 'blue'), ('x=7', 'blue'),
             ('移项变号！', 'red'), ('2. 求面积。', ''), ('S=6×4=24', ''), ('漏乘一半', 'red')]
    return {'text': '\n'.join(t for t, _ in lines), 'blocks': [
        {'type': 'text', 'text': text, 'ink': ink, 'bbox': [10, i*30, 100, i*30+20]}
        for i, (text, ink) in enumerate(lines)]}


class Classifier(DeepSeekClassifier):
    def __init__(self):
        self.calls = []

    def complete_json(self, prompt, data, max_tokens):
        if isinstance(data, list):
            assert data[3]['ink'] == 'red' and data[3]['bbox'][1] == 90
            return {'questions': [{'line': 1, 'title': '解方程'}, {'line': 5, 'title': '求面积'}],
                    'parts': [{'line': n, 'role': role} for n, role in
                              [(2, 'steps'), (3, 'answer'), (4, 'teacher'), (6, 'steps'), (7, 'teacher')]]}
        self.calls.append(data)
        return {'primary': 'KP-2.1.01', 'skill': '由平行线求角', 'needsReview': False,
                'mistakeReason': '运算错误', 'correction': '重新计算'}


class HandwritingTests(unittest.TestCase):
    def test_colour_cues(self):
        try:
            import numpy as np
        except ImportError:
            self.skipTest('Requires the OCR runtime')
        pixels = np.full((50, 100, 3), 255, dtype=np.uint8)
        pixels[10:15, :40] = (25, 20, 185)
        pixels[10:15, 60:] = (155, 20, 10)
        self.assertEqual(ink_hint(pixels, [0, 0, 50, 50]), 'red')
        self.assertEqual(ink_hint(pixels, [50, 0, 100, 50]), 'blue')
        self.assertEqual(ink_hint(pixels, [0, 0, 100, 50]), 'mixed-red')
        self.assertEqual(ink_hint(pixels, [30, 30, 45, 45]), '')
        # RGB subpixel edges are very close and repeat on opposite sides of the glyph.
        screen = np.full((20, 96, 3), 255, dtype=np.uint8)
        screen[:, ::6] = (30, 45, 160)
        screen[:, 1::6] = (8, 8, 8)
        screen[:, 2::6] = (180, 50, 25)
        self.assertEqual(ink_hint(screen, [0, 0, 96, 20]), '')
        screen[5:10, 0:48] = (10, 10, 210)
        self.assertEqual(ink_hint(screen, [0, 0, 96, 20]), 'mixed-red')

    def test_pair_keeps_graph_and_promotes_conclusions_even_when_tagged_as_steps(self):
        stem = {'text': '求 a、b 和总量（TB）', 'hasFigure': True, 'width': 300, 'height': 400,
                'blocks': [{'type': 'text', 'text': '求 a、b 和总量（TB）'},
                           {'type': 'chart', 'text': '', 'bbox': [1, 10, 80, 70]}]}
        work = {'text': '① 求 a、b\n代入两点\n$ \\therefore a=12, b=5 $\n② 25÷5=5T\n∴共 $ 5+2=7 $T'}

        def split(lines):
            self.assertEqual([l['page'] for l in lines], ['question']*2 + ['answer']*5)
            return {'questions': [{'line': 1, 'title': '分段函数'}],
                    'parts': [{'line': i, 'role': 'steps'} for i in range(3, 8)]}

        for classifier in (split, None):
            result = recognize_pair(stem, work, classifier)
            q, = result['questions']
            self.assertEqual(q['answer'], 'a=12, b=5\n7 TB')
            self.assertEqual(q['text'], stem['text'])
            self.assertEqual(q['blocks'], stem['blocks'])
            self.assertIn(work['text'], q['rawText'])
            self.assertIn('5+2=7', q['steps'])
            self.assertFalse(q['separationNeedsReview'])
            self.assertEqual(q['teacherFeedback'], '')

    def test_do_not_solve_for_student_or_promote_red_corrections(self):
        stem = {'text': '求数值'}
        work = {'text': '解：2+3=6\n∴ 5', 'blocks': [
            {'text': '解：2+3=6', 'type': 'text'}, {'text': '∴ 5', 'type': 'text', 'ink': 'red'}]}
        q, = recognize_pair(stem, work)['questions']
        self.assertFalse(q['answer'])
        self.assertEqual(q['steps'], '2+3=6')
        self.assertEqual(q['teacherFeedback'], '∴ 5')
        self.assertTrue(q['separationNeedsReview'])
        q, = recognize_pair(stem, {'text': '解：计算总量\n∴ 共 9+1=12T'})['questions']
        self.assertEqual(q['answer'], '12T')

    def test_answer_span_inside_equation_does_not_split_the_formula(self):
        stem = {'text': '已知两点，求直线的斜率。'}
        work = {'text': '得 $ 50n+k=3800 $ $ k=300 $\n∴ n=70'}
        def split(_):
            return {'questions': [{'line': 1, 'title': '斜率'}], 'parts': [
                {'line': 2, 'role': 'steps'}, {'line': 2, 'role': 'answer', 'quote': 'k=300'}]}
        q, = recognize_pair(stem, work, split)['questions']
        self.assertFalse(q['separationNeedsReview'])
        self.assertEqual(q['answer'], 'n=70')
        self.assertEqual(q['steps'], work['text'])
        self.assertEqual(q['uncertainText'], '')

    def test_pair_keeps_answer_order_and_does_not_include_grading_marks(self):
        stem = {'text': '求两问的答案。'}
        work = {'text': '答：3\n∴ 6+2=8\n✓'}
        q, = recognize_pair(stem, work)['questions']
        self.assertEqual(q['answer'], '3\n8')
        self.assertNotIn('✓', q['steps'])
        self.assertEqual(q['teacherFeedback'], '✓')
        printed, = recognize_questions({'text': '阅读材料\n所以这两个角相等。\n请给出理由。'})['questions']
        self.assertFalse(printed['answer'])

    def test_pair_transfer_is_one_checked_record(self):
        pages = [PNG, PNG + b'work']
        body = len(PNG).to_bytes(4, 'big') + b''.join(pages)
        class PairedModel(Classifier):
            def split_questions(self, lines):
                return {'questions': [{'line': 1, 'title': '计算'}], 'parts': []}
        model = PairedModel()
        seen = []
        def read(data):
            seen.append(data)
            return {'text': '计算 3+4' if data == PNG else '解：3+4=8\n答：8'}
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        server = make_server(('127.0.0.1', 0), folder.name, read, model)
        self.addCleanup(server.server_close)
        self.store = server.transfers
        self.addCleanup(self.store.close)
        for invalid in (body[:4]+PNG+PNG, body[:4]+PNG+b'invalid', b'\x00\x00\x00\x00'+PNG):
            with self.assertRaises(TransferError):
                self.store.upload(invalid, '', 'student', paired=True)
        receipt = self.store.upload(body, '', 'student', paired=True)
        self.tid = receipt['transferId']
        with self.assertRaises(TransferError):
            self.store.claim(receipt['code'], 'student')
        self.wait(False)
        self.assertEqual(seen, pages)
        self.assertFalse(model.calls)
        with self.assertRaises(TransferError):
            self.store.acknowledge(self.tid, hashlib.sha256(PNG).hexdigest(), len(PNG), 'student')
        self.store.acknowledge(self.tid, hashlib.sha256(body).hexdigest(), len(body), 'student')
        q, = self.wait(True)
        self.assertEqual(q['analysis']['answer'], '8')
        self.assertEqual(len(model.calls), 1)
        self.assertFalse((self.store.directory / (self.tid + '.blob')).exists())

    def test_inline_and_untrusted_attribution(self):
        text = '1. 计算 2+3=（ 6 ） 错了\nA. 4 B. 5\n参考答案：5'
        result = {'questions': [{'line': 1, 'title': '加法'}],
                  'parts': [{'line': 1, 'role': 'answer', 'quote': '6'},
                            {'line': 1, 'role': 'teacher', 'quote': '错了'},
                            {'line': 2, 'role': 'answer'}, {'line': 3, 'role': 'answer'},
                            {'line': 1, 'role': 'answer', 'quote': '不存在的答案'}]}
        q = recognize_questions({'text': text}, lambda _: result)['questions'][0]
        self.assertEqual(q['rawText'], text)
        self.assertEqual(q['answer'], '6')
        self.assertEqual(q['teacherFeedback'], '错了')
        self.assertEqual(q['referenceText'], '5')
        self.assertIn('A. 4 B. 5', q['text'])
        self.assertNotIn('错了', q['text'])
        self.assertNotIn('6', q['text'])

    def test_fallback_mixed_text_and_review(self):
        q = recognize_questions({'text': '求 x。 解：2x=4 答：x=2 老师批改：正确'})['questions'][0]
        self.assertEqual((q['text'], q['steps'], q['answer'], q['teacherFeedback']),
                         ('求 x。', '2x=4', 'x=2', '正确'))
        def unavailable(_):
            raise ValueError()
        parsed = recognize_questions(sheet(), unavailable)
        self.assertEqual(parsed['questionRecognition'], 'fallback')
        self.assertTrue(parsed['questions'][0]['separationNeedsReview'])
        self.assertNotIn('变号', parsed['questions'][0]['steps'])
        self.assertEqual(parsed['questions'][1]['teacherFeedback'], '漏乘一半')

    def upload(self, image, classifier):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        server = make_server(('127.0.0.1', 0), folder.name, lambda _: image, classifier)
        self.addCleanup(server.server_close)
        self.store = server.transfers
        self.addCleanup(self.store.close)
        self.analysis = server.practice.analysis
        self.tid = self.store.upload(PNG, 'work.png', 'student')['transferId']
        self.wait(False)
        if classifier:
            self.assertFalse(classifier.calls)
        self.store.acknowledge(self.tid, hashlib.sha256(PNG).hexdigest(), len(PNG), 'student')
        return self.wait(True)

    def wait(self, complete):
        for _ in range(300):
            job = self.store.ocr_status(self.tid, 'student', include_analysis=True)
            if job['status'] == 'succeeded':
                questions = job['result']['questions']
                if not complete or not any(q.get('analysisPending') for q in questions):
                    return questions
            time.sleep(.01)
        self.fail(str(job))

    def test_automatic_analysis_separates_questions_and_survives_edits(self):
        model = Classifier()
        first, second = self.upload(sheet(), model)
        self.assertEqual(len(model.calls), 2)
        self.assertEqual(model.calls[0]['题干和选项'], '1. 解方程 2x+3=11。')
        self.assertEqual(model.calls[0]['学生答案'], 'x=7')
        self.assertEqual(model.calls[0]['学生解题过程'], '2x=11+3')
        self.assertEqual(model.calls[0]['教师批改'], '移项变号！')
        self.assertEqual(model.calls[1]['学生答案'], '')
        self.assertEqual(second['analysis']['mistakeReason'], '运算错误')
        self.assertNotIn('移项', second['rawText'])
        self.assertEqual(first['analysis']['answer'], 'x=7')
        with self.assertRaises(TransferError) as denied:
            self.analysis.get(self.tid, 'other')
        self.assertEqual(denied.exception.status, 404)
        save = lambda **packet: self.analysis.save(self.tid, 'student', packet)['analysis']
        save(action='edit', primary='KP-1.1.06')
        edited = save(action='saveWork', stem='解方程', steps='步骤\n'*500, answer='x=4', teacherFeedback='')
        self.assertEqual(edited['mistakeReason'], '')
        self.assertTrue(edited['workConfirmed'])
        self.assertEqual(save(reanalyze=True)['primary'], 'KP-1.1.06')
        self.assertEqual(model.calls[-1]['学生答案'], 'x=4')
        self.assertEqual(model.calls[-1]['教师批改'], '')
        self.assertEqual(model.calls[-1]['题干和选项'], '解方程')
        self.assertEqual(self.wait(True)[1]['analysis'], second['analysis'])
        with self.assertRaises(AnalysisError):
            save(action='saveWork', steps='长'*8001)

    def test_ambiguous_or_teacher_only_is_not_scored(self):
        class Uncertain(Classifier):
            def split_questions(self, lines):
                return {'questions': [{'line': 1, 'title': '第一题'}, {'line': 4, 'title': '第二题'}],
                        'parts': [{'line': 3, 'role': 'uncertain'}]}
        model = Uncertain()
        a, b = self.upload({'text': '1. 计算\n答：2\n无法辨认\n2. 计算\n批注：过程呢？'}, model)
        self.assertEqual(a['uncertainText'], '无法辨认')
        self.assertTrue(a['separationNeedsReview'])
        self.assertEqual(b['teacherFeedback'], '过程呢？')
        self.assertEqual(model.calls, [])
        analysis = self.analysis.save(self.tid + '-2', 'student', {})['analysis']
        self.assertEqual((analysis['mistakeReason'], analysis['correction']), ('', ''))

    def test_failed_analysis_does_not_fail_ocr_or_loop(self):
        class Failing(Classifier):
            def __call__(self, *args, **kwargs):
                self.calls.append(1)
                raise AnalysisError('暂不可用', 503)
        model = Failing()
        first, second = self.upload(sheet(), model)
        self.assertEqual(first['analysisError'], '暂不可用')
        self.assertEqual(second['steps'], 'S=6×4=24')
        self.assertEqual(self.wait(True)[0]['answer'], 'x=7')
        self.assertEqual(len(model.calls), 2)

    def test_legacy_extraction_only_previews_and_manual_save_without_ai(self):
        self.upload({'text': '测试题'}, None)
        original = {'text': '原题\n解：2+2\n答：4\n教师批改：正确'}
        with self.store.lock, self.store.db:
            self.store.db.execute('UPDATE ocr_jobs SET result=? WHERE id=?', (json.dumps(original), self.tid))
        preview = self.analysis.save(self.tid, 'student', {'action': 'extractWork'})['extracted']
        self.assertEqual(preview['answer'], '4')
        self.assertEqual(self.analysis.get(self.tid, 'student'), (original, None))
        self.analysis.save(self.tid, 'student', dict(action='saveWork', stem='原题', answer='4'))
        self.assertEqual(self.analysis.get(self.tid, 'student')[1]['answer'], '4')
