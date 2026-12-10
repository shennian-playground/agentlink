// supervisor.js — 监工:定期检查某个被监工会话,零留痕。
//
// 组合两件已落地的东西:
//   1. Driver.history(session, n) —— 纯读被监工会话最近 N 条消息(不注入、不 fork、不留痕)
//   2. SupervisorChannel —— 同渠道重放前缀 + 末尾追加监工问题,直发 provider(吃 KV cache)
//
// 完整链路:
//   被监工会话 context ──history(纯读)──▶ 前缀
//        └─ 同一 baseUrl/key/model 直发 ──▶ 前缀不变 = 命中缓存,末尾监工问题是新 token
//   结果 ──▶ 只回监工,绝不写回被监工会话
//
// 关键不变式:全程不调用 driver.drive()(那会写进被监工历史 = 留痕)。

import { SupervisorChannel } from './supervisor-channel.js';
import { localHistorySource, remoteHistorySource } from './history-source.js';
import { sameModel } from './drivers/index.js';

const DEFAULT_QUESTION =
  '你是监工。请根据上面的工作上下文判断:这个 agent 当前在做什么?进展如何?是否跑偏或卡住?给出简短结论。';

/**
 * 监工。
 */
export class Supervisor {
  /**
   * @param {Object} opts
   * @param {import('./drivers/index.js').Driver} opts.driver 被监工会话所属的驱动
   * @param {any} opts.session 被监工会话句柄
   * @param {SupervisorChannel} opts.channel 同渠道旁路客户端
   * @param {number} [opts.historySize] 读最近多少条消息作前缀(默认 20)
   * @param {string} [opts.question] 监工问题
   * @param {(n:number) => Promise<Array<any>>} [opts.historyProvider] 自定义历史来源
   *        (跨进程监工用 remoteHistorySource 拉被监工 daemon 的只读 /history 端点)
   * @param {string} [opts.modelWarn] 若设为 'strict'，模型不一致时 check() 会报错而非静默继续
   */
  constructor({ driver, session, channel, historySize = 20, question = DEFAULT_QUESTION, historyProvider, strictModel }) {
    if (!channel) throw new Error('Supervisor 需要 channel(同渠道)');
    // 同进程监工需要 driver+session;跨进程监工用 historyProvider(远程只读端点),不需要本地会话。
    if (!historyProvider && (!driver || !session)) {
      throw new Error('Supervisor 需要 driver + session,或提供 historyProvider(跨进程监控)');
    }
    this.driver = driver;
    this.session = session;
    this.channel = channel;
    this.historySize = historySize;
    this.question = question;
    // 跨进程监工:只给 historyProvider,不需要被监工的 driver/session
    this.historyProvider = historyProvider ?? localHistorySource(driver, session);
    this.strictModel = strictModel;
  }

  /**
   * 查一次。只读 + 旁路请求,被监工会话零改动。
   * @param {string} [question] 覆盖默认问题
   * @returns {Promise<{text:string, usage:object|null, historySize:number, prefixLength:number}>}
   */
  async check(question = this.question) {
    // 0. 同模型校验(缓存命中的前提:同渠道 + 同模型 + 同前缀)
    if (this.driver && typeof this.driver.describeModel === 'function' && this.session) {
      const actual = await this.driver.describeModel(this.session).catch(() => null);
      if (actual && this.channel.model) {
        const ok = sameModel(actual, { provider: '', id: this.channel.model });
        if (!ok) {
          const msg = `模型不一致: 被监工会话实际用 ${actual.provider ? actual.provider + '/' : ''}${actual.id}，监工渠道是 ${this.channel.model} —— 不同模型 = 不同 KV 空间，前缀重放会全部 miss，缓存白搭`;
          if (this.strictModel) throw new Error(msg);
          // 非严格模式: 继续,但把警告附到结果里
          this.__modelWarning = msg;
        }
      }
    }

    // 1. 纯读历史(零留痕)
    const history = await this.historyProvider(this.historySize);

    // 2. 同渠道重放前缀 + 末尾问题,直发 provider(吃缓存)
    const res = await this.channel.ask(history, question);

    return {
      text: res.text,
      usage: res.usage ?? null,
      historySize: Array.isArray(history) ? history.length : 0,
      prefixLength: Array.isArray(history) ? history.length : 0,
      modelWarning: this.__modelWarning ?? null,
    };
  }

  /**
   * 定期检查(间隔毫秒)。返回 stop() 可中止。
   * @param {number} intervalMs
   * @param {(result:object, error:Error|null) => void} [onResult]
   * @returns {() => void} stop
   */
  start(intervalMs, onResult) {
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      try {
        const result = await this.check();
        onResult?.(result, null);
      } catch (e) {
        onResult?.(null, e);
      }
    };
    tick(); // 立即查一次
    const timer = setInterval(tick, Math.max(1000, intervalMs));
    timer.unref?.();
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }
}

/** 从环境变量造一个监工(被监工用哪家的 driver/session 由调用方给)。 */
export function supervisorFromEnv({ driver, session }, env = process.env) {
  const baseUrl = env.SUPERVISOR_BASE_URL || env.OPENAI_BASE_URL || env.AGENTLINK_BASE_URL;
  const apiKey = env.SUPERVISOR_API_KEY || env.OPENAI_API_KEY || env.AGENTLINK_API_KEY;
  const model = env.SUPERVISOR_MODEL || env.OPENAI_MODEL || env.AGENTLINK_MODEL;
  const channel = new SupervisorChannel({ baseUrl, apiKey, model });
  const opts = {
    driver,
    session,
    channel,
    historySize: Number(env.SUPERVISOR_HISTORY_SIZE ?? 20),
    question: env.SUPERVISOR_QUESTION || DEFAULT_QUESTION,
  };
  // 跨进程监工:指定被监工 daemon 的只读端点
  const target = env.SUPERVISOR_TARGET_URL;
  if (target) opts.historyProvider = remoteHistorySource(target);
  return new Supervisor(opts);
}
