"""The loopback desktop's authenticated bridge to the CloudBase HTTP gateway."""
import hashlib
import base64
import json
import re
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from local_accounts import AccountError, valid_token


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class CloudLogin:
    def __init__(self, url, key):
        parsed = urlsplit(url)
        if (parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password
                or parsed.query or parsed.fragment or not parsed.path.strip('/')):
            raise ValueError('Cloud login requires the HTTPS URL of the CloudBase gateway route.')
        if not key or len(key) < 32 or not re.fullmatch(r'[A-Za-z0-9_-]+', key):
            raise ValueError('MATH_WEB_BRIDGE_KEY must be a URL-safe secret of at least 32 characters.')
        self.url = url
        self.key = key
        self.opener = build_opener(NoRedirect())

    def _send(self, action, browser, code=None, classroom_hash=None):
        if not valid_token(browser):
            raise AccountError('找不到此浏览器发起的登录请求。', 404)
        payload = {'action': action, 'browserHash': hashlib.sha256(browser.encode('ascii')).hexdigest()}
        if code is not None:
            payload['code'] = code
        if classroom_hash:
            payload['classroomHash'] = classroom_hash
        return self._request(payload)

    @staticmethod
    def _proof(session_token):
        return hashlib.sha256(('classroom-v1:' + session_token).encode('ascii')).hexdigest()

    def classroom(self, session_token, packet):
        return self._request({'action': 'classroom', 'proof': self._proof(session_token), 'input': packet})

    def photos(self, session_token, **packet):
        return self._request({'action': 'photos', 'proof': self._proof(session_token), 'input': packet})

    def download_photo(self, session_token, photo_id):
        if not isinstance(photo_id, str) or not re.fullmatch(r'[a-f0-9]{64}', photo_id):
            raise AccountError('题图编号无效。', 400)
        meta = self.photos(session_token, op='get', photoId=photo_id)
        size, step = meta.get('size'), meta.get('partSize')
        if (meta.get('photoId') != photo_id or type(size) is not int or not 0 < size <= 20 * 1024 * 1024
                or step != 320 * 1024 or meta.get('parts') != (size + step - 1) // step):
            raise AccountError('云端题图信息不完整，请稍后重试。', 502)
        data = bytearray()
        for index in range(meta['parts']):
            part = self.photos(session_token, op='part', photoId=photo_id, index=index)
            try:
                raw = base64.b64decode(part['data'], validate=True)
            except (KeyError, ValueError, TypeError) as error:
                raise AccountError('云端题图内容不完整，请重试。', 502) from error
            if len(raw) != min(step, size - len(data)) or hashlib.sha256(raw).hexdigest() != part.get('sha256'):
                raise AccountError('云端题图分片校验失败，请重试。', 502)
            data.extend(raw)
        return bytes(data), meta['name']

    def revoke_classroom(self, session_token):
        if valid_token(session_token):
            self._request({'action': 'revokeClassroom', 'proof': self._proof(session_token)})

    def _request(self, payload):
        request = Request(self.url, data=json.dumps(payload, ensure_ascii=False).encode(), headers={
            'Content-Type': 'application/json', 'X-Math-Bridge-Key': self.key
        })
        try:
            with self.opener.open(request, timeout=12) as response:
                result = json.loads(response.read(512 * 1024))
            if not isinstance(result, dict):
                raise ValueError('Unexpected cloud response')
            return result
        except HTTPError as error:
            if error.code in {400, 401, 403, 404, 409, 410, 429, 502, 503}:
                try:
                    result = json.loads(error.read(8192))
                    message = result.get('error', '') if isinstance(result, dict) else ''
                except (ValueError, OSError):
                    message = ''
                if isinstance(message, str) and message and len(message) <= 200:
                    raise AccountError(message, error.code) from error
            raise AccountError('无法访问云端登录网关，请检查路由和函数配置。', 502) from error
        except (URLError, OSError, ValueError) as error:
            raise AccountError('云端登录服务暂不可用，请检查网络和网关。', 502) from error

    def begin(self, browser):
        result = self._send('begin', browser)
        code, expires = result.get('code'), result.get('expiresAt')
        if (not isinstance(code, str) or not re.fullmatch(r'[0-9]{6}', code)
                or type(expires) not in (int, float)):
            raise AccountError('云端未返回有效的登录码。', 502)
        return {'code': code, 'expiresAt': expires, 'cloudDebug': True}

    def redeem(self, browser, code, session_token):
        if not isinstance(code, str) or not re.fullmatch(r'[0-9]{6}', code):
            raise AccountError('登录码无效。', 404)
        proof_hash = hashlib.sha256(self._proof(session_token).encode('ascii')).hexdigest()
        result = self._send('redeem', browser, code, proof_hash)
        if result.get('status') == 'pending':
            return None
        return self._read_grant(result)

    def password_login(self, browser, session_token, username, password, role, *, register=False):
        result = self._request({
            'action': 'registerPassword' if register else 'passwordLogin',
            'browserHash': hashlib.sha256(browser.encode('ascii')).hexdigest(),
            'classroomHash': hashlib.sha256(self._proof(session_token).encode('ascii')).hexdigest(),
            'username': username, 'password': password, 'role': role,
        })
        return self._read_grant(result)

    def manage_account(self, action, session_token, *, browser=None, **fields):
        if browser is not None:
            if not valid_token(browser):
                raise AccountError('找不到此浏览器发起的绑定请求。', 404)
            fields['browserHash'] = hashlib.sha256(browser.encode('ascii')).hexdigest()
        return self._request({'action': action, 'proof': self._proof(session_token), **fields})

    @staticmethod
    def _read_grant(result):
        user_id = result.get('userId')
        if result.get('status') != 'authenticated' or not isinstance(user_id, str) or not re.fullmatch(r'[a-f0-9]{32}', user_id):
            raise AccountError('云端未返回有效账号。', 502)
        role = result.get('role', 'student')
        if role not in ('student', 'teacher'):
            raise AccountError('云端未返回有效登录身份。', 502)
        return user_id, role
