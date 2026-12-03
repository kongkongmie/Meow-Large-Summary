import { fetchJson, withRequestSignal } from './network.js';

// 2.0: summaries live in the user's own files folder (user/files), not in a
// world book. The host never scans this file, so a summary is no longer subject
// to the world-info budget, recursion or macro expansion, and it is injected
// only by this extension. The shape inside stays { entries: { uid: entry } } so
// every archive, history and recovery routine keeps working unchanged.
export const STORE_FILE = 'meow-large-summary__store.json';
export const STORE_LABEL = '喵喵大总结存档';
const STORE_FORMAT = 'meow-large-summary-store';
const STORE_VERSION = 1;

function utf8ToBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

function unwrap(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const entries = raw.format === STORE_FORMAT ? raw.entries : null;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
        throw new Error(`${STORE_LABEL}文件格式无效，已停止操作。请在酒馆的 data/<用户>/user/files 里检查 ${STORE_FILE}。`);
    }
    const deleted = raw.deleted && typeof raw.deleted === 'object' && !Array.isArray(raw.deleted) ? raw.deleted : undefined;
    return deleted ? { entries, deleted } : { entries };
}

// null: the file does not exist yet (or the host answered with a page for a
// missing path). A broken file throws instead of being treated as empty, so a
// later save can never overwrite records that merely failed to parse.
export async function readStore(context, options = {}) {
    return await withRequestSignal(async signal => {
        const response = await fetch(`/user/files/${encodeURIComponent(STORE_FILE)}`, { cache: 'no-store', signal,
            headers: context.getRequestHeaders?.() });
        if (response.status === 404) return null;
        if (!response.ok) {
            const error = new Error(`读取${STORE_LABEL}失败（HTTP ${response.status}）：请检查酒馆服务和登录状态。`);
            error.status = response.status;
            throw error;
        }
        const body = await response.text();
        if (!body.trim()) return null;
        let raw;
        try { raw = JSON.parse(body); }
        catch {
            // Some hosts answer a missing static file with a page, others with a
            // login page. Only the host's own file check may call it missing:
            // treating a login page as "empty" could overwrite every summary.
            if (/^\s*</.test(body) && await storeFileMissing(context, signal)) return null;
            throw new Error(/^\s*</.test(body)
                ? `读取${STORE_LABEL}时酒馆返回了网页（/user/files/${STORE_FILE}），可能是登录页或代理错误页。请检查登录状态后重试。`
                : `${STORE_LABEL}文件内容损坏，已停止操作。请在酒馆的 data/<用户>/user/files 里检查 ${STORE_FILE}。`);
        }
        return unwrap(raw);
    }, options);
}

async function storeFileMissing(context, signal) {
    const url = `user/files/${STORE_FILE}`;
    try {
        const response = await fetch('/api/files/verify', { method: 'POST', signal,
            headers: { ...context.getRequestHeaders?.(), 'Content-Type': 'application/json' }, body: JSON.stringify({ urls: [url] }) });
        if (!response.ok) return false;
        const verified = JSON.parse(await response.text());
        return verified?.[url] === false;
    } catch (error) {
        if (signal?.aborted) throw error;
        return false;
    }
}

export async function writeStore(context, data, options = {}) {
    if (!data?.entries || typeof data.entries !== 'object' || Array.isArray(data.entries)) throw new Error(`${STORE_LABEL}数据无效，已停止保存。`);
    // deleted: archive IDs the user removed on purpose, so a chat that still
    // keeps a copy in its own file does not offer to bring the summary back.
    const deleted = data.deleted && typeof data.deleted === 'object' && Object.keys(data.deleted).length ? data.deleted : undefined;
    const payload = JSON.stringify({ format: STORE_FORMAT, version: STORE_VERSION, savedAt: new Date().toISOString(), entries: data.entries, deleted });
    await fetchJson('/api/files/upload', {
        method: 'POST', headers: { ...context.getRequestHeaders?.(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: STORE_FILE, data: utf8ToBase64(payload) }), cache: 'no-cache',
    }, { label: `保存${STORE_LABEL}失败`, timeoutMs: 60000, ...options });
}

export async function saveVerifiedStore(context, data, verify, options = {}) {
    await writeStore(context, data, options);
    const saved = await readStore(context, options);
    if (!saved || !verify(saved)) throw new Error(`${STORE_LABEL}保存后未能读回确认，请重试。`);
    return saved;
}

// ── Keeping macros out of the summary ─────────────────────────────────────
// The host expands macros in every injected prompt, so a summary that happens
// to contain {{random::…}}, {{// …}} or <USER> would run them. A word joiner
// between the braces breaks every macro syntax of both host engines; the final
// prompt hook removes it again, so the model receives the original text.
const JOINER = '⁠';
const LEGACY_TAGS = '(?:user|bot|char|group|charifnotgroup)>';
const ESCAPES = [
    [/\{(?=\{)/g, `{${JOINER}`],
    [/\}(?=\})/g, `}${JOINER}`],
    [new RegExp(`<(?=${LEGACY_TAGS})`, 'gi'), `<${JOINER}`],
    // Prompt-template extensions (EJS) evaluate <% … %> in every prompt too.
    [/<(?=%)/g, `<${JOINER}`],
];
const UNESCAPES = [
    [new RegExp(`\\{${JOINER}(?=\\{)`, 'g'), '{'],
    [new RegExp(`\\}${JOINER}(?=\\})`, 'g'), '}'],
    [new RegExp(`<${JOINER}(?=${LEGACY_TAGS})`, 'gi'), '<'],
    [new RegExp(`<${JOINER}(?=%)`, 'g'), '<'],
];

export function escapeMacros(text) {
    let value = String(text ?? '');
    for (const [pattern, replacement] of ESCAPES) value = value.replace(pattern, replacement);
    return value;
}

export function unescapeMacros(text) {
    if (typeof text !== 'string' || !text.includes(JOINER)) return text;
    let value = text;
    for (const [pattern, replacement] of UNESCAPES) value = value.replace(pattern, replacement);
    return value;
}

// An invisible mark the macro puts in front of the memory, so the prompt hook
// can tell whether the preset really placed it. It never reaches the model.
export const MACRO_MARK = '\u2063\u2064\u2063';

export function stripMacroMark(text) {
    return typeof text === 'string' && text.includes(MACRO_MARK) ? text.split(MACRO_MARK).join('') : text;
}

// Applies fn to every text part of a chat-completion message list, in place.
export function mapMessageText(messages, fn) {
    let changed = false;
    for (const message of Array.isArray(messages) ? messages : []) {
        if (typeof message?.content === 'string') {
            const next = fn(message.content);
            if (next !== message.content) { message.content = next; changed = true; }
        } else if (Array.isArray(message?.content)) {
            for (const part of message.content) {
                if (typeof part?.text !== 'string') continue;
                const next = fn(part.text);
                if (next !== part.text) { part.text = next; changed = true; }
            }
        }
    }
    return changed;
}
