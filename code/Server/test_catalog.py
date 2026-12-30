"""Verify graph persistence, external updates and authenticated write boundaries over HTTP."""
from contextlib import closing
import json
from pathlib import Path
import shutil
import sqlite3
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from server import QUESTION_DATABASE, make_server


class GraphTests(unittest.TestCase):
    def test_classroom_edits_are_isolated_from_the_public_catalog(self):
        with tempfile.TemporaryDirectory() as folder:
            database = Path(folder) / 'questions.db'
            shutil.copy(QUESTION_DATABASE, database)
            with patch('server.QUESTION_DATABASE', database):
                server = make_server(('127.0.0.1', 0), folder, local_accounts=True)
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                with server.transfers.lock, server.transfers.db:
                    teacher = server.accounts._issue_session('teacher-test', 'web', server.accounts.clock(), role='teacher')
                    other = server.accounts._issue_session('other-teacher-test', 'web', server.accounts.clock(), role='teacher')
                    student = server.accounts._issue_session('student-test', 'web', server.accounts.clock())
                base = f'http://127.0.0.1:{server.server_port}/api/'
                def request(route, token='', body=None):
                    req = Request(base + route, data=json.dumps(body).encode() if body else None,
                                  headers={'X-Math-Request':'1', 'Cookie':'math_account=' + token})
                    with urlopen(req, timeout=5) as response:
                        return json.load(response)

                graph = request('knowledge-map', teacher)
                point = graph['points'][0]
                public_question = next(q for q in graph['questions'] if q['primary']['code'] == point['code'])
                self.assertEqual(graph['chapters'][0]['domain'], '数与代数')
                self.assertTrue(public_question['skill'])
                edit = dict(action='editPoint', chapter=4, code=point['code'], name='本班修改', revision=graph['revision'])
                self.assertFalse(graph['canEditGraph'])
                with self.assertRaises(HTTPError) as missing:
                    request('knowledge-map', teacher, edit)
                self.assertEqual(missing.exception.code, 409)
                path = 'account/web/classroom'
                room = request(path, teacher, dict(action='create', name='一班'))['room']
                request(path, other, dict(action='create', name='二班'))
                student_room = request(path, student, dict(action='join', name='小林', code=room['code']))['room']
                graph = request('knowledge-map', teacher)
                self.assertEqual(graph['className'], '一班')
                self.assertEqual(graph['classPractice']['total'], 1)
                self.assertTrue(graph['canEditGraph'])
                grade = {'questionId': public_question['id'], 'correct': False, 'role': 'teacher', 'point': 'wrong-point'}
                self.assertEqual(request('exam-results', student, grade)['classPractice'], 'recorded')
                self.assertEqual(request('knowledge-map', teacher)['classPractice']['questions'][public_question['id']],
                                 {'right': 0, 'wrong': 1})
                self.assertEqual(request('knowledge-map', teacher)['classPractice']['points'],
                                 {point['code']: {'right': 0, 'wrong': 1}})
                self.assertEqual(request('knowledge-map', other)['classPractice']['questions'], {})
                self.assertNotIn('classPractice', request('knowledge-map', student))
                with self.assertRaises(HTTPError) as teacher_grade:
                    request('exam-results', teacher, grade)
                self.assertEqual(teacher_grade.exception.code, 403)
                with self.assertRaises(HTTPError) as forged:
                    request(path, student, {'action': 'recordPractice', **grade, 'role': 'student'})
                self.assertEqual(forged.exception.code, 403)
                edit['revision'] = graph['revision']
                for token, status in [(student, 403), ('', 401)]:
                    with self.assertRaises(HTTPError) as denied:
                        request('knowledge-map', token, dict(edit, role='teacher'))
                    self.assertEqual(denied.exception.code, status)
                with self.assertRaises(HTTPError) as bypass:
                    request(path, teacher, {'action': 'writeGraph'})
                self.assertEqual(bypass.exception.code, 403)
                self.assertTrue(request('knowledge-map', teacher, edit)['ok'])
                with self.assertRaises(HTTPError) as conflict:
                    request('knowledge-map', teacher, edit)
                self.assertEqual(conflict.exception.code, 409)

                updated = request('knowledge-map', student)
                self.assertFalse(updated['canEditGraph'])
                self.assertEqual(updated['points'][0], dict(point, name='本班修改', chapter=4))
                question = next(q for q in updated['questions'] if q['primary']['code'] == point['code'])
                self.assertEqual(question['primary']['name'], '本班修改')
                self.assertEqual(question['domain'], '图形与几何')
                self.assertEqual(question['skill'], public_question['skill'])
                self.assertEqual(request('exams/' + question['id'])['primary']['name'], point['name'])
                self.assertEqual(request('knowledge-map', other)['points'][0], point)
                self.assertEqual(request('knowledge-map')['points'][0], point)

                request('knowledge-map', teacher, dict(action='addChapter', name='本班章节', revision=updated['revision']))
                updated = request('knowledge-map', student)
                chapter = updated['chapters'][-1]
                self.assertLess(chapter['id'], 0)
                self.assertEqual(chapter['domain'], '班级自定义')
                request('knowledge-map', teacher, dict(action='renameChapter', name='期末复习', chapter=chapter['id'],
                                                        revision=updated['revision']))
                updated = request('knowledge-map', student)
                self.assertEqual(updated['chapters'][-1]['name'], '期末复习')
                request('knowledge-map', teacher, dict(action='addPoint', name='本班知识点', code='KP-9999.1.1',
                                                        chapter=chapter['id'], revision=updated['revision']))
                updated = request('knowledge-map', student)
                self.assertIn(dict(code='KP-9999.1.1', name='本班知识点', chapter=chapter['id']), updated['points'])

                delete = dict(action='deletePoint', code=point['code'], revision=updated['revision'])
                for token, status in [(student, 403), ('', 401)]:
                    with self.assertRaises(HTTPError) as denied:
                        request('knowledge-map', token, delete)
                    self.assertEqual(denied.exception.code, status)
                with self.assertRaises(HTTPError) as unknown:
                    request('knowledge-map', teacher, dict(delete, code='KP-9999.9.9'))
                self.assertEqual(unknown.exception.code, 404)
                self.assertTrue(request('knowledge-map', teacher, delete)['ok'])
                with self.assertRaises(HTTPError) as stale:
                    request('knowledge-map', teacher, delete)
                self.assertEqual(stale.exception.code, 409)
                deleted = request('knowledge-map', teacher)
                self.assertEqual(deleted['deletedPoints'], [dict(point, name='本班修改', chapter=4)])
                self.assertNotIn(point['code'], [p['code'] for p in deleted['points']])
                self.assertEqual(deleted['classPractice']['questions'][public_question['id']]['wrong'], 1)
                self.assertEqual(request('exams/' + public_question['id'])['primary']['name'], point['name'])
                student_map = request('knowledge-map', student)
                self.assertNotIn('deletedPoints', student_map)
                self.assertEqual(student_map['points'], deleted['points'])
                self.assertEqual(request('knowledge-map', other)['points'][0], point)
                self.assertEqual(request('knowledge-map')['points'][0], point)
                restore = dict(action='restorePoint', code=point['code'], revision=deleted['revision'])
                with self.assertRaises(HTTPError) as denied:
                    request('knowledge-map', student, restore)
                self.assertEqual(denied.exception.code, 403)
                request('knowledge-map', teacher, restore)
                restored = request('knowledge-map', teacher)
                self.assertEqual(restored['deletedPoints'], [])
                self.assertEqual(restored['points'], updated['points'])

                request('knowledge-map', teacher, dict(delete, code='KP-9999.1.1', revision=restored['revision']))
                removed = request('knowledge-map', student)
                self.assertNotIn('KP-9999.1.1', [p['code'] for p in removed['points']])
                request('knowledge-map', teacher, dict(action='addPoint', name='重新添加', code='KP-9999.1.1',
                                                        chapter=chapter['id'], revision=removed['revision']))
                self.assertEqual(request('knowledge-map', teacher)['deletedPoints'], [])
                self.assertIn(dict(code='KP-9999.1.1', name='重新添加', chapter=chapter['id']),
                              request('knowledge-map', student)['points'])
                request(path, student, dict(action='leave', memberId=student_room['me']['id']))
                self.assertEqual(request('knowledge-map', teacher)['classPractice']['questions'], {})
                self.assertIsNone(request('knowledge-map', student)['className'])
                self.assertEqual(request('knowledge-map', student)['points'][0], point)

                with closing(sqlite3.connect(database)) as db, db:
                    self.assertEqual(db.execute('SELECT 名称,单元ID FROM 知识点 WHERE 知识点编码=?', (point['code'],)).fetchone(),
                                     (point['name'], point['chapter']))
                    db.execute('UPDATE 知识点 SET 名称=? WHERE 知识点编码=?', ('公共库更新', point['code']))
                self.assertEqual(request('knowledge-map', student)['points'][0]['name'], '公共库更新')
                self.assertEqual(request('knowledge-map', teacher)['points'][0]['name'], '本班修改')
            finally:
                server.shutdown()
                worker.join()
                server.server_close()
                server.transfers.close()
