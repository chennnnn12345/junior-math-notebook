"""Account-scoped practice and review for photo mistakes and exam questions."""
import json
import re
from datetime import datetime, timedelta, timezone

from mistake_analysis import AnalysisError
from photo_questions import question_ocr, split_question_id


CHINA_TIME = timezone(timedelta(hours=8))


class Practice:
    def __init__(self, store, analysis, catalog, clock=None):
        self.store = store
        self.analysis = analysis
        self.catalog = catalog
        self.clock = clock or (lambda: datetime.now(CHINA_TIME))
        self.bank = {}
        self.by_point = {}
        for exam in analysis.exams:
            point = exam['primary']['code']
            if point in analysis.vocab:
                self.bank[exam['id']] = point
                self.by_point.setdefault(point, []).append({
                    key: exam[key] for key in ('id', 'year', 'number', 'title', 'type', 'paper')
                })
        with store.db:
            store.db.executescript("""
                CREATE TABLE IF NOT EXISTS practice_attempts (
                    id INTEGER PRIMARY KEY,
                    owner TEXT NOT NULL,
                    request_id TEXT NOT NULL,
                    transfer_id TEXT NOT NULL,
                    question_id TEXT NOT NULL,
                    point TEXT NOT NULL,
                    answer TEXT NOT NULL,
                    submitted_at TEXT NOT NULL,
                    correct INTEGER,
                    checked_at TEXT,
                    streak INTEGER,
                    due_date TEXT,
                    UNIQUE (owner, request_id)
                );
                CREATE INDEX IF NOT EXISTS practice_by_point
                    ON practice_attempts (owner, point, id);
                CREATE INDEX IF NOT EXISTS practice_by_photo
                    ON practice_attempts (owner, transfer_id, question_id, id);
                CREATE VIEW IF NOT EXISTS active_practice AS
                    SELECT * FROM practice_attempts WHERE transfer_id NOT IN (SELECT id FROM removed_mistakes)
                    AND substr(transfer_id,1,32)||'-*' NOT IN (SELECT id FROM removed_mistakes);
            """)

    def photo_source(self, photo, number):
        label = json.loads(photo['label']) if photo['label'] else None
        ocr = question_ocr(json.loads(photo['ocr']) if photo['ocr'] else None, number)
        if not ocr:
            raise AnalysisError('请先完成错题识别。', 409)
        suffix = f'-{number}' if number > 1 else ''
        source = {'id': f'local-{photo["sha"]}{suffix}', 'title': ocr.get('title') or photo['name']}
        if not self.analysis.ready_for_practice(label):
            return source, None, []
        if not label.get('edited'):
            source['automatic'] = True
        return source, label['primary'], self.analysis.recommend(label.get('stem', ocr['text']), label, same_point=True)

    def source(self, owner, transfer_id, question_id=None):
        if transfer_id == 'bank':
            point = self.bank.get(question_id)
            if not point:
                raise AnalysisError('这道真题暂时无法练习。', 404)
            return {}, point, self.by_point[point]
        photo_id, number = split_question_id(transfer_id)
        photo = self.store.db.execute("""
            SELECT t.sha, t.name, a.result AS label, o.result AS ocr
            FROM transfers t
            LEFT JOIN mistake_analysis a ON a.id=?
            LEFT JOIN ocr_jobs o ON o.id=t.id AND o.status='succeeded'
            WHERE t.id=? AND t.session=? AND t.acknowledged=1 AND t.state<>'expired'
        """, (transfer_id, photo_id, owner)).fetchone()
        if not photo:
            raise AnalysisError('请先接收这张错题照片。', 404)
        if self.store.is_removed(transfer_id):
            raise AnalysisError('这道错题已删除，请刷新今日复习。', 404)
        source, point, questions = self.photo_source(photo, number)
        if not point:
            raise AnalysisError('请先核对并保存错题的主知识点。', 409)
        if question_id is not None and question_id not in {item['id'] for item in questions}:
            raise AnalysisError('这道真题不在当前错题的同类练习中。', 404)
        return source, point, questions

    def progress(self, owner, point):
        row = self.store.db.execute("""
            SELECT * FROM active_practice WHERE owner=? AND point=? AND correct IS NOT NULL
            ORDER BY checked_at DESC, id DESC LIMIT 1
        """, (owner, point)).fetchone()
        return row

    def view(self, owner, transfer_id, question_id):
        with self.store.lock:
            photo, point, questions = self.source(owner, transfer_id, question_id)
            attempt = self.store.db.execute("""
                SELECT id, answer, correct, submitted_at FROM practice_attempts
                WHERE owner=? AND transfer_id=? AND question_id=? AND point=? ORDER BY id DESC LIMIT 1
            """, (owner, transfer_id, question_id, point)).fetchone()
            progress = self.progress(owner, point)
        with self.catalog.connection() as db:
            items = self.catalog.questions(db, question_id)
        if not items:
            raise AnalysisError('这道真题暂时无法读取。', 404)
        question = items[0]
        if attempt is None:
            question.pop('answer')
            question.pop('explanation')
        return {'question': question, 'attempt': dict(attempt) if attempt else None,
                'streak': progress['streak'] if progress else 0,
                'dueDate': progress['due_date'] if progress else None,
                'point': self.analysis.vocab[point]['name'], 'questions': questions,
                'mistakeId': photo.get('id'), 'automatic': photo.get('automatic', False),
                'today': self.clock().date().isoformat()}

    def save(self, owner, transfer_id, question_id, packet):
        action = packet.get('action')
        checked_at = None
        with self.store.lock, self.store.db:
            _, point, _ = self.source(owner, transfer_id, question_id)
            now = self.clock()
            if action == 'submit':
                self.submit(owner, transfer_id, question_id, point, packet, now)
            elif action == 'check':
                checked_at = self.check(owner, transfer_id, question_id, point, packet, now)
            else:
                raise AnalysisError('练习操作无效。')
        result = self.view(owner, transfer_id, question_id)
        if checked_at:
            result['checkedAt'] = int(datetime.fromisoformat(checked_at).timestamp() * 1_000_000)
        return result

    def submit(self, owner, transfer_id, question_id, point, packet, now):
        answer, request_id = packet.get('answer'), packet.get('requestId')
        if not isinstance(answer, str) or not 1 <= len(answer.strip()) <= 300:
            raise AnalysisError('请输入 1 至 300 字的作答。')
        if not isinstance(request_id, str) or not re.fullmatch(r'[0-9a-f-]{36}', request_id):
            raise AnalysisError('作答编号无效，请刷新后重试。')
        prior = self.store.db.execute("""
            SELECT transfer_id, question_id, point, answer FROM practice_attempts WHERE owner=? AND request_id=?
        """, (owner, request_id)).fetchone()
        if prior:
            if tuple(prior) != (transfer_id, question_id, point, answer.strip()):
                raise AnalysisError('这次作答已提交，请刷新后重试。', 409)
            return
        pending = self.store.db.execute("""
            SELECT 1 FROM practice_attempts WHERE owner=? AND transfer_id=? AND question_id=?
            AND point=? AND correct IS NULL
        """, (owner, transfer_id, question_id, point)).fetchone()
        if pending:
            raise AnalysisError('已有待核对作答，请刷新后继续。', 409)
        self.store.db.execute("""
            INSERT INTO practice_attempts (owner, request_id, transfer_id, question_id, point, answer, submitted_at)
            VALUES (?,?,?,?,?,?,?)
        """, (owner, request_id, transfer_id, question_id, point, answer.strip(), now.isoformat()))

    def check(self, owner, transfer_id, question_id, point, packet, now):
        attempt_id, correct = packet.get('attemptId'), packet.get('correct')
        if type(attempt_id) is not int or type(correct) is not bool:
            raise AnalysisError('请选择作答是否正确。')
        row = self.store.db.execute("""
            SELECT correct, checked_at FROM practice_attempts WHERE id=? AND owner=? AND transfer_id=? AND question_id=? AND point=?
        """, (attempt_id, owner, transfer_id, question_id, point)).fetchone()
        if row is None:
            raise AnalysisError('作答记录不存在，请刷新后重试。', 404)
        if row['correct'] is not None:
            if row['correct'] != correct:
                raise AnalysisError('这次作答已经核对，请刷新查看结果。', 409)
            return row['checked_at']
        previous = self.progress(owner, point)
        streak = 0
        if correct:
            streak = min(2, (previous['streak'] if previous else 0) + 1)
            if (streak == 2 and previous['question_id'] == question_id and
                    previous['checked_at'][:10] == now.date().isoformat()):
                streak = previous['streak']
        days = 7 if streak == 2 else 1 if streak == 1 else 0
        checked_at = now.isoformat()
        self.store.db.execute("""
            UPDATE practice_attempts SET correct=?, checked_at=?, streak=?, due_date=? WHERE id=?
        """, (correct, checked_at, streak, (now.date() + timedelta(days=days)).isoformat(), attempt_id))
        return checked_at

    def entry(self, transfer_id, photo, point, question):
        return {'transferId': transfer_id, 'mistakeId': photo.get('id'), 'photoName': photo.get('title'),
                'automatic': photo.get('automatic', False), 'point': self.analysis.vocab[point]['name'],
                'question': question}

    def starters(self, day, occupied):
        # A stable daily selection. Reloading the page never creates practice records.
        points = list(self.by_point)
        if not points:
            return []
        offset = day.toordinal() * 3 % len(points)
        result = []
        for point in (points[offset:] + points[:offset])[:3]:
            if point not in occupied:
                questions = self.by_point[point]
                question = questions[day.toordinal() % len(questions)]
                result.append(self.entry('bank', {}, point, question))
        return result

    def review(self, owner):
        day = self.clock().date()
        today = day.isoformat()
        items, pending, blocked = [], [], []
        occupied = set()
        initial = {}
        with self.store.lock:
            rows = self.store.db.execute("""
                SELECT a.* FROM active_practice a WHERE a.owner=? AND (a.correct IS NULL OR a.id=(
                    SELECT b.id FROM active_practice b WHERE b.owner=a.owner AND b.point=a.point
                    AND b.correct IS NOT NULL ORDER BY b.checked_at DESC, b.id DESC LIMIT 1
                ))
                ORDER BY a.correct IS NOT NULL, a.due_date, a.streak, a.point
            """, (owner,)).fetchall()
            for row in rows:
                transfer_id = row['transfer_id']
                try:
                    # A changed skill can reorder the current three recommendations.
                    require_question = transfer_id == 'bank' or row['correct'] is None
                    photo, point, questions = self.source(owner, transfer_id, row['question_id'] if require_question else None)
                except AnalysisError:
                    continue
                if point != row['point'] or not questions:
                    continue
                if row['correct'] is None:
                    question = next(q for q in questions if q['id'] == row['question_id'])
                    pending.append(self.entry(transfer_id, photo, point, question))
                    occupied.add(point)
                    continue
                if point in occupied:
                    continue
                occupied.add(point)
                question = next((q for q in questions if q['id'] != row['question_id']), questions[0])
                items.append(dict(self.entry(transfer_id, photo, point, question),
                                  dueDate=row['due_date'], streak=row['streak']))

            photos = self.store.db.execute("""
                SELECT a.id, t.sha, t.name, a.result AS label, o.result AS ocr
                FROM active_mistakes a JOIN transfers t ON t.id=substr(a.id, 1, 32)
                JOIN ocr_jobs o ON o.id=t.id AND o.status='succeeded'
                WHERE t.session=? AND t.acknowledged=1 AND t.state<>'expired'
                ORDER BY a.saved_order DESC
            """, (owner,)).fetchall()
        for row in photos:
            _, number = split_question_id(row['id'])
            try:
                photo, point, questions = self.photo_source(row, number)
            except AnalysisError:
                continue
            if not questions:
                blocked.append({'mistakeId': photo['id'], 'photoName': photo['title'],
                                'reason': '请核对并保存主知识点' if not point else '题库暂无同知识点真题'})
            elif point not in occupied and (point not in initial or
                                            (initial[point]['automatic'] and not photo.get('automatic'))):
                initial[point] = self.entry(row['id'], photo, point, questions[0])
        has_tasks = pending or initial or any(item['dueDate'] <= today for item in items)
        suggestions = [] if has_tasks else self.starters(day, occupied)
        return {'today': today, 'items': items, 'pending': pending, 'initial': list(initial.values()),
                'suggestions': suggestions, 'blocked': blocked}
