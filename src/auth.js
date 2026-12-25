import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import nacl from 'tweetnacl';
import { writeJsonAtomic } from './fsutil.js';

const scrypt = promisify(scryptCallback);
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const DEFAULT_ACCOUNT = {
  username: 'admin',
  salt: 'ff6cf1e5dcbe928f867f3039a3052f51',
  hash: '77744ac57c286486447da88e2e9acfe91bdb08b9e1a4d31454ca3c996a9b32c8',
};
const SESSION_MS = 30 * 86_400_000;
const CHALLENGE_MS = 2 * 60_000;
const LOCK_MS = 60_000;
const MAX_FAILS = 5;
const MIN_LENGTH = 8;

export class AuthError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const hashPassword = (password, salt) => scrypt(password, Buffer.from(salt, 'hex'), 32, SCRYPT);

export class Auth {
  constructor(dataDir, { now = Date.now } = {}) {
    this.file = path.join(dataDir, 'account.json');
    this.now = now;
    this.account = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : DEFAULT_ACCOUNT;
    if (!this.account.username || !this.account.salt || !this.account.hash) throw new Error(`File ${this.file} bị hỏng`);
    this.keys = nacl.box.keyPair();
    this.challenges = new Map();
    this.sessions = new Map();
    this.fails = new Map();
  }

  get username() { return this.account.username; }
  get isDefault() { return this.account.hash === DEFAULT_ACCOUNT.hash; }

  challenge() {
    const now = this.now();
    for (const [id, until] of this.challenges) if (until <= now || this.challenges.size >= 500) this.challenges.delete(id);
    const id = randomBytes(16).toString('hex');
    this.challenges.set(id, now + CHALLENGE_MS);
    return { publicKey: Buffer.from(this.keys.publicKey).toString('base64'), challenge: id };
  }

  open(sealed) {
    let data;
    try {
      const [box, nonce, key] = ['box', 'nonce', 'key'].map((k) => new Uint8Array(Buffer.from(String(sealed[k]), 'base64')));
      data = JSON.parse(Buffer.from(nacl.box.open(box, nonce, key, this.keys.secretKey)).toString('utf8'));
    } catch {
      throw new AuthError(400, 'Phiên đăng nhập đã cũ, thử lại');
    }
    const until = this.challenges.get(data.challenge);
    this.challenges.delete(data.challenge);
    if (!until || until <= this.now()) throw new AuthError(400, 'Phiên đăng nhập đã cũ, thử lại');
    return data;
  }

  async verify(ip, username, password) {
    const now = this.now();
    for (const [key, f] of this.fails) if (f.until <= now) this.fails.delete(key);
    const f = this.fails.get(ip) || { count: 0, until: 0 };
    if (f.count >= MAX_FAILS) throw new AuthError(429, 'Sai nhiều lần, chờ 1 phút rồi thử lại');
    f.count++;
    f.until = now + LOCK_MS;
    this.fails.set(ip, f);
    const hash = await hashPassword(String(password ?? '').slice(0, 200), this.account.salt);
    const ok = timingSafeEqual(hash, Buffer.from(this.account.hash, 'hex')) && username === this.account.username;
    if (ok) this.fails.delete(ip);
    return ok;
  }

  async login(sealed, ip) {
    const { username, password } = this.open(sealed);
    if (!await this.verify(ip, String(username ?? '').trim().toLowerCase(), password)) throw new AuthError(401, 'Sai tài khoản hoặc mật khẩu');
    const token = randomBytes(32).toString('hex');
    this.sessions.set(token, this.now() + SESSION_MS);
    return token;
  }

  check(token) {
    const until = this.sessions.get(token);
    if (!until) return false;
    if (until > this.now()) return true;
    this.sessions.delete(token);
    return false;
  }

  logout(token) {
    this.sessions.delete(token);
  }

  async changePassword(sealed, ip, token) {
    const { current, next } = this.open(sealed);
    if (typeof next !== 'string' || next.length < MIN_LENGTH || next.length > 200) throw new AuthError(400, `Mật khẩu mới phải có từ ${MIN_LENGTH} đến 200 ký tự`);
    if (next === current) throw new AuthError(400, 'Mật khẩu mới phải khác mật khẩu cũ');
    if (!await this.verify(ip, this.account.username, current)) throw new AuthError(400, 'Mật khẩu hiện tại không đúng');
    const salt = randomBytes(16).toString('hex');
    const account = { username: this.account.username, salt, hash: (await hashPassword(next, salt)).toString('hex') };
    writeJsonAtomic(this.file, account, true);
    fs.chmodSync(this.file, 0o600);
    this.account = account;
    for (const key of this.sessions.keys()) if (key !== token) this.sessions.delete(key);
  }
}
