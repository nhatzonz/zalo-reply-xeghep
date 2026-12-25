export const KICK_CODES = [3000, 3003];

const RETRY_DELAYS_MS = [5_000, 10_000, 30_000, 60_000];

export class ConnectionKeeper {
  constructor({ listener, probe, onRestored, onKicked, log = () => {}, now = Date.now, tickMs = 30_000, confirmMs = 15_000, notifyMinMs = 30_000, stableMs = 60_000, connectTimeoutMs = 30_000 }) {
    Object.assign(this, { listener, probe, onRestored, onKicked, log, now, tickMs, confirmMs, notifyMinMs, stableMs, connectTimeoutMs });
    this.connected = false;
    this.stopped = false;
    this.offline = false;
    this.manual = false;
    this.attempts = 0;
    this.failedProbes = 0;
    this.lostAt = null;
    this.connectedAt = 0;
    this.connectingSince = null;
    this.reconnects = 0;
    this.lastRestoredAt = null;
    this.lastTick = now();
    listener.on('connected', () => this.handleConnected());
    listener.on('closed', (code) => this.handleClosed(code));
  }

  start() {
    this.connect();
    this.ticker = setInterval(() => this.tick().catch((e) => this.log(`Kiểm tra kết nối lỗi: ${e.message}`)), this.tickMs);
    this.ticker.unref?.();
  }

  connect() {
    clearTimeout(this.retryTimer);
    if (this.stopped || this.listener.ws) return;
    this.connectingSince = this.now();
    try {
      this.listener.start();
    } catch (e) {
      this.log(`Không mở được kết nối: ${e.message}`);
      this.connectingSince = null;
      this.scheduleRetry();
    }
  }

  scheduleRetry() {
    const delay = RETRY_DELAYS_MS[Math.min(this.attempts, RETRY_DELAYS_MS.length - 1)];
    this.attempts++;
    this.log(`Thử kết nối lại sau ${delay / 1000} giây (lần ${this.attempts})`);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  handleConnected() {
    this.connected = true;
    this.connectedAt = this.now();
    this.connectingSince = null;
    this.log('Đã kết nối Zalo');
    clearTimeout(this.confirmTimer);
    if (this.lostAt !== null) this.confirmTimer = setTimeout(() => this.confirmRestored(), this.confirmMs);
  }

  confirmRestored() {
    const from = this.lostAt;
    const to = this.connectedAt;
    const manual = this.manual;
    this.lostAt = null;
    this.manual = false;
    this.reconnects++;
    this.lastRestoredAt = to;
    if (manual || to - from >= this.notifyMinMs) this.onRestored({ from, to, ms: to - from, manual });
  }

  handleClosed(code) {
    const wasStable = this.connected && this.now() - this.connectedAt >= this.stableMs;
    this.connected = false;
    this.connectingSince = null;
    clearTimeout(this.confirmTimer);
    if (KICK_CODES.includes(code)) {
      this.stopped = true;
      clearInterval(this.ticker);
      clearTimeout(this.retryTimer);
      this.onKicked(code);
      return;
    }
    this.log(`Mất kết nối Zalo, mã ${code}`);
    if (wasStable) this.attempts = 0;
    this.lostAt ??= this.now();
    this.scheduleRetry();
  }

  reconnect({ manual = false } = {}) {
    if (this.stopped) return;
    this.manual ||= manual;
    this.attempts = 0;
    this.lostAt ??= this.now();
    clearTimeout(this.confirmTimer);
    if (this.listener.ws) this.listener.ws.terminate();
    else this.connect();
  }

  async tick() {
    if (this.stopped) return;
    const now = this.now();
    const slept = now - this.lastTick > this.tickMs * 2.5;
    this.lastTick = now;
    if (slept) {
      this.log('Máy vừa ngủ dậy, kết nối lại');
      this.reconnect();
      return;
    }
    if (this.connectingSince !== null && now - this.connectingSince > this.connectTimeoutMs) {
      this.log('Kết nối bị treo, bỏ và thử lại');
      this.listener.ws?.terminate();
    }
    if (await this.probe()) {
      this.failedProbes = 0;
      if (this.offline) {
        this.offline = false;
        this.log('Mạng đã có lại');
        this.reconnect();
      }
      return;
    }
    this.failedProbes++;
    if (this.failedProbes >= 2 && !this.offline) {
      this.offline = true;
      this.lostAt ??= now;
      this.log('Mất mạng, không tới được Zalo');
    }
  }
}
