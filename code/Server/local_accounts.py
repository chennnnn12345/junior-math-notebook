"""Loopback account testing with persistent users and revocable sessions."""
import hashlib
import re
import secrets
import sqlite3
import time


class AccountError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def token_hash(token):
    return hashlib.sha256(token.encode('ascii')).hexdigest()


def valid_token(token):
    return isinstance(token, str) and re.fullmatch(r'[A-Za-z0-9_-]{43}', token)


class LocalAccounts:
    def __init__(self, store, clock=time.time, challenge_ttl=120, session_ttl=86400):
        self.store = store
        self.clock = clock
        self.challenge_ttl = challenge_ttl
        self.session_ttl = session_ttl
        self.login_checks = {}
        with store.lock, store.db:
            store.db.executescript("""
                CREATE TABLE IF NOT EXISTS account_users (
                    id TEXT PRIMARY KEY, identity TEXT UNIQUE NOT NULL, created_at REAL NOT NULL);
                CREATE TABLE IF NOT EXISTS account_sessions (
                    token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, channel TEXT NOT NULL,
                    expires_at REAL NOT NULL, role TEXT NOT NULL DEFAULT 'student');
                CREATE TABLE IF NOT EXISTS account_web_logins (
                    code_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL, expires_at REAL NOT NULL,
                    approved_by TEXT, consumed INTEGER NOT NULL DEFAULT 0, approved_role TEXT NOT NULL DEFAULT 'student');
            """)

            for table, column in (('account_sessions', 'role'), ('account_web_logins', 'approved_role')):
                columns = {row['name'] for row in store.db.execute(f'PRAGMA table_info({table})')}
                if column not in columns:
                    store.db.execute(f"ALTER TABLE {table} ADD COLUMN {column} TEXT NOT NULL DEFAULT 'student'")

    def _issue_session(self, user_id, channel, now, token=None, role='student'):
        token = token or secrets.token_urlsafe(32)
        self.store.db.execute('INSERT INTO account_sessions (token_hash,user_id,channel,expires_at,role) VALUES (?, ?, ?, ?, ?)',
                              (token_hash(token), user_id, channel, now + self.session_ttl, role))
        return token

    def _session(self, token, channel, now):
        if valid_token(token):
            row = self.store.db.execute(
                'SELECT user_id, role FROM account_sessions WHERE token_hash=? AND channel=? AND expires_at>?',
                (token_hash(token), channel, now)).fetchone()
            if row:
                return row
        raise AccountError('登录已失效，请重新登录。', 401)

    def session(self, token, channel):
        with self.store.lock:
            return self._session(token, channel, self.clock())

    def user(self, token, channel):
        return self.session(token, channel)['user_id']

    def start_cloud_session(self, user_id, token, role):
        with self.store.lock, self.store.db:
            now = self.clock()
            self.store.db.execute('DELETE FROM account_sessions WHERE expires_at<=?', (now,))
            return self._issue_session(user_id, 'web-cloud', now, token, role)

    def sign_in_for_test(self, profile, *, channel='mini'):
        if profile not in ('student-a', 'student-b', 'teacher-test'):
            raise AccountError('请选择本机测试账号。')
        with self.store.lock, self.store.db:
            now = self.clock()
            # A unique identity also prevents duplicate accounts when two sessions start together.
            self.store.db.execute('DELETE FROM account_sessions WHERE expires_at<=?', (now,))
            self.store.db.execute('INSERT OR IGNORE INTO account_users VALUES (?, ?, ?)',
                                  (secrets.token_hex(16), profile, now))
            user = self.store.db.execute('SELECT id FROM account_users WHERE identity=?', (profile,)).fetchone()
            role = 'teacher' if profile == 'teacher-test' else 'student'
            return user['id'], self._issue_session(user['id'], channel, now, role=role), role

    def logout(self, token, channel):
        if valid_token(token):
            with self.store.lock, self.store.db:
                self.store.db.execute('DELETE FROM account_sessions WHERE token_hash=? AND channel=?',
                                      (token_hash(token), channel))

    def begin(self, browser):
        browser = browser if valid_token(browser) else secrets.token_urlsafe(32)
        with self.store.lock, self.store.db:
            now = self.clock()
            expires = now + self.challenge_ttl
            self.store.db.execute('DELETE FROM account_web_logins WHERE expires_at<?', (now - 86400,))
            for _ in range(32):
                code = f'{secrets.randbelow(1000000):06d}'
                inserted = self.store.db.execute('INSERT OR IGNORE INTO account_web_logins (code_hash,browser_hash,expires_at) VALUES (?, ?, ?)',
                                                 (token_hash(code), token_hash(browser), expires))
                if inserted.rowcount:
                    break
            else:
                raise AccountError('登录请求较多，请稍后再试。', 503)
        return browser, code, expires

    def _challenge(self, code, now, browser=None):
        if not isinstance(code, str) or not re.fullmatch(r'[0-9]{6}', code) or (browser is not None and not valid_token(browser)):
            raise AccountError('登录码无效。', 404)
        row = self.store.db.execute('SELECT * FROM account_web_logins WHERE code_hash=?',
                                    (token_hash(code),)).fetchone()
        if not row or (browser is not None and row['browser_hash'] != token_hash(browser)):
            raise AccountError('找不到此浏览器发起的登录请求。', 404)
        if row['expires_at'] <= now:
            raise AccountError('登录码已过期，请在电脑上重新获取。', 410)
        if row['consumed']:
            raise AccountError('登录码已使用，请在电脑上重新获取。', 409)
        return row

    def approve(self, code, token, confirm=False, role='student'):
        with self.store.lock, self.store.db:
            now = self.clock()
            mini = self._session(token, 'mini', now)
            user_id = mini['user_id']
            recent = [t for t in self.login_checks.get(user_id, []) if t > now - 60]
            if len(recent) >= 12:
                raise AccountError('尝试过于频繁，请一分钟后再试。', 429)
            self.login_checks[user_id] = recent + [now]
            row = self._challenge(code, now)
            if row['approved_by'] and row['approved_by'] != user_id:
                raise AccountError('本次请求已由另一个账号确认。', 409)
            if confirm and role not in ('student', 'teacher'):
                raise AccountError('请选择学生或教师身份。')
            if confirm and not row['approved_by']:
                self.store.db.execute('UPDATE account_web_logins SET approved_by=?, approved_role=? WHERE code_hash=?',
                                      (user_id, role, row['code_hash']))
            return {'status': 'approved' if confirm or row['approved_by'] else 'pending',
                    'expiresAt': row['expires_at'], 'canTeach': True,
                    'role': row['approved_role'] if row['approved_by'] else role if confirm else None}

    def redeem(self, code, browser):
        with self.store.lock, self.store.db:
            now = self.clock()
            row = self._challenge(code, now, browser or '')
            if not row['approved_by']:
                return None
            updated = self.store.db.execute(
                'UPDATE account_web_logins SET consumed=1 WHERE code_hash=? AND consumed=0', (row['code_hash'],))
            if not updated.rowcount:
                raise AccountError('登录码已使用，请在电脑上重新获取。', 409)
            user_id, role = row['approved_by'], row['approved_role']
            return user_id, self._issue_session(user_id, 'web', now, role=role), role
