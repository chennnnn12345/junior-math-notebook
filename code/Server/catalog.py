"""Live knowledge map and exam projections from the project question database."""
from contextlib import closing, contextmanager
import hashlib
import json
import re
import sqlite3

from local_accounts import AccountError


class Catalog:
    def __init__(self, path):
        self.path = path

    @contextmanager
    def connection(self):
        with closing(sqlite3.connect(self.path.resolve().as_uri() + '?mode=ro', uri=True)) as db:
            db.row_factory = sqlite3.Row
            db.execute('PRAGMA foreign_keys=ON')
            with db:
                db.execute('BEGIN')
                yield db

    @staticmethod
    def graph(db, classroom=None):
        chapters = {row['id']: dict(row) for row in db.execute(
            'SELECT 单元ID AS id, 单元名 AS name, 领域 AS domain FROM 单元 ORDER BY 单元ID')}
        points = {row['code']: dict(row) for row in db.execute('SELECT 知识点编码 AS code, 名称 AS name, 单元ID AS chapter FROM 知识点 ORDER BY 知识点编码')}
        deleted = []
        base = [list(chapters.values()), list(points.values())]
        version = classroom['version'] if classroom is not None else None
        revision = hashlib.sha256(json.dumps([base, version]).encode()).hexdigest()
        if classroom is not None:
            for chapter in classroom['chapters']:
                chapter_id = chapter['id']
                if chapter_id < 0 or chapter_id in chapters:
                    original = chapters.get(chapter_id)
                    chapters[chapter_id] = dict(chapter, domain=original['domain'] if original else '班级自定义')
            for override in classroom['points']:
                original = points.get(override['code'])
                # A class-only code does not take over a code later added to the public catalog.
                if (override['added'] and original is not None) or (not override['added'] and original is None):
                    continue
                point = {key: override[key] for key in ('code', 'name', 'chapter')}
                if point['chapter'] not in chapters:
                    if original is None:
                        continue
                    point['chapter'] = original['chapter']
                # Keep deletions in the class overlay so shared points stay intact.
                if override.get('deleted'):
                    points.pop(point['code'], None)
                    deleted.append(point)
                else:
                    points[point['code']] = point
        return dict(chapters=list(chapters.values()), points=list(points.values()), deletedPoints=deleted, revision=revision,
                    className=classroom['name'] if classroom is not None else None)

    @staticmethod
    def apply_graph_labels(graph, questions):
        chapters = {chapter['id']: chapter for chapter in graph['chapters']}
        points = {point['code']: point for point in graph['points']}
        for question in questions:
            for tag in [question['primary'], *question['related']]:
                point = points.get(tag['code'])
                if point:
                    tag['name'] = point['name']
            primary = points.get(question['primary']['code'])
            if primary:
                chapter = chapters[primary['chapter']]
                question.update(topic=chapter['name'], domain=chapter['domain'])

    @staticmethod
    def questions(db, question_id=None):
        columns = ', q.题干HTML AS stem, q.答案HTML AS answer, q.解析HTML AS explanation, q.原卷备注 AS sourceNote, q.原卷标签JSON AS sourceTags' if question_id else ''
        sql = """SELECT q.题目ID AS id, q.版本 AS version, q.题号 AS number, q.题型 AS type,
                 q.标题 AS title, q.原题库主题 AS topic, q.词表外主标签 AS fallback,
                 p.年份 AS year, p.试卷名 AS paper, p.来源文件 AS source """ + columns + """
                 FROM 题目 q JOIN 试卷 p USING(试卷ID)
                 WHERE q.版本=(SELECT MAX(v.版本) FROM 题目 v WHERE v.题目ID=q.题目ID)"""
        params = (question_id,) if question_id else ()
        rows = db.execute(sql + (' AND q.题目ID=?' if question_id else '') + ' ORDER BY year, number', params)
        by_key = {}
        for row in rows:
            item = dict(row)
            item['primary'] = dict(code=None, name=item.pop('fallback') or '待标注')
            if question_id:
                item['sourceTags'] = json.loads(item['sourceTags'])
            item['related'] = []
            by_key[item['id'], item.pop('version')] = item
        tags = db.execute("""SELECT r.题目ID, r.题目版本, r.标注位置, k.知识点编码, k.名称, u.单元名, u.领域, r.具体考法
                             FROM 题目知识点 r JOIN 知识点 k USING(知识点编码) JOIN 单元 u USING(单元ID)"""
                          + (' WHERE r.题目ID=?' if question_id else '') + ' ORDER BY r.标注位置', params)
        for question, version, position, code, name, chapter, domain, skill in tags:
            item = by_key.get((question, version))
            if item is not None:
                tag = dict(code=code, name=name)
                if position == '主知识点':
                    item.update(primary=tag, topic=chapter, domain=domain, skill=skill)
                else:
                    item['related'].append(tag)
        return list(by_key.values())

    @staticmethod
    def graph_change(db, classroom, packet):
        graph = Catalog.graph(db, classroom)
        if packet.get('revision') != graph['revision']:
            raise AccountError('导图已更新，请关闭编辑框并核对最新内容后重试。', 409)
        action, chapter = packet.get('action'), packet.get('chapter')
        code = packet.get('code')
        if action in ('deletePoint', 'restorePoint'):
            deleting = action == 'deletePoint'
            candidates = graph['points'] if deleting else graph['deletedPoints']
            point = next((row for row in candidates if row['code'] == code), None)
            if point is None:
                raise AccountError('知识点不存在或状态已改变，请刷新后重试。', 404)
            added = db.execute('SELECT 1 FROM 知识点 WHERE 知识点编码=?', (code,)).fetchone() is None
            return dict(section='points', row=dict(point, added=added, deleted=deleting))
        name = packet.get('name')
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 60:
            raise AccountError('名称应为 1 至 60 个字符。')
        name = name.strip()
        if action == 'addChapter':
            chapter = min([0, *(row['id'] for row in graph['chapters'])]) - 1
        elif type(chapter) is not int or chapter not in {row['id'] for row in graph['chapters']}:
            raise AccountError('请选择已有章节。')
        if action in ('addChapter', 'renameChapter'):
            return dict(section='chapters', row=dict(id=chapter, name=name))
        if action not in ('addPoint', 'editPoint'):
            raise AccountError('不支持的编辑操作。')
        if not isinstance(code, str) or not re.fullmatch(r'KP-[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}', code):
            raise AccountError('请填写形如 KP-1.1.01 的知识点编码。')
        exists = any(row['code'] == code for row in graph['points'])
        previous = next((row for row in classroom['points'] if row['code'] == code), None)
        if action == 'addPoint' and (exists or (previous and not previous.get('deleted'))):
            raise AccountError('知识点编码已存在。', 409)
        if action == 'editPoint' and not exists:
            raise AccountError('知识点不存在。', 404)
        added = db.execute('SELECT 1 FROM 知识点 WHERE 知识点编码=?', (code,)).fetchone() is None
        return dict(section='points', row=dict(code=code, name=name, chapter=chapter, added=added))
