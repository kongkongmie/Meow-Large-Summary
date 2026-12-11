import { SUMMARY_TASK_INSTRUCTION } from './summary-prompt.js';

// 2.1: a summary request, as 咩咩 laid it out (2026-12-11):
//   【任务说明】 + the task line
//   以下是所需资料： + the visible chat history (world info optional) + the saved summary
//   总结模板： + the user's template
//   【资料结束】 + the closing line
// The preset, other extensions' injections and (unless chosen) world info stay out.
export const TASK_HEAD = `【任务说明】\n${SUMMARY_TASK_INSTRUCTION}`;
export const MATERIAL_HEAD = '以下是所需资料：';
export const MATERIAL_END = '【资料结束】请依据以上资料按照模板要求执行总结，不生成新剧情。';
const MEMORY_HEADING = '【历史大总结】以下是这个聊天此前已保存的大总结，新总结要与它衔接，不重复记录：';
export const WORLD_INFO_HEADING = '【世界书】';

const templateBlock = template => `总结模板：\n${template}\n\n${MATERIAL_END}`;

// chat: the host chat. regex: the host's getRegexedString / regex_placement, or null.
// Returns { index, role, text } for every visible floor, as the host would send it.
export function visibleHistory(chat, regex, endIndex = chat.length - 1) {
    const visible = [];
    for (let index = 0; index <= Math.min(endIndex, chat.length - 1); index++) {
        const message = chat[index];
        if (!message || message.is_system) continue;
        visible.push({ index, message });
    }
    return visible.flatMap(({ index, message }, position) => {
        let text = String(message.mes ?? '');
        if (regex?.getRegexedString && regex.regex_placement) {
            const placement = message.is_user ? regex.regex_placement.USER_INPUT : regex.regex_placement.AI_OUTPUT;
            try { text = regex.getRegexedString(text, placement, { isPrompt: true, depth: visible.length - position - 1 }); }
            catch { /* a broken user script must not stop the summary: send the text as stored */ }
        }
        text = String(text ?? '');
        return text.trim() ? [{ index, role: message.is_user ? 'user' : 'assistant', text }] : [];
    });
}

// One request without segments: the history goes in as the chat's own turns.
export function buildDirectRequest({ history = [], memory = '', template }) {
    const messages = [{ role: 'system', content: `${TASK_HEAD}\n\n${MATERIAL_HEAD}` }];
    for (const item of history) messages.push({ role: item.role, content: item.text });
    if (String(memory ?? '').trim()) messages.push({ role: 'system', content: `${MEMORY_HEADING}\n${String(memory).trim()}` });
    messages.push({ role: 'user', content: templateBlock(template) });
    return messages;
}

// Segments, merges, compression and memory updates: the material is one quoted
// text, so the whole request is one message in the same layout.
export function sourceRequestText(task, template, source) {
    return `${TASK_HEAD}\n本次任务：${task}。资料是本次唯一事实来源；模板中的“上文”“全部剧情”均仅指这些资料。\n\n`
        + `${MATERIAL_HEAD}\n${source}\n\n${templateBlock(template)}`;
}

export function buildSourceRequest({ prompt }) {
    return [{ role: 'user', content: prompt }];
}

// The activated world info goes right after the task head, in the host's order.
export function insertWorldInfo(messages, texts) {
    const items = (texts ?? []).filter(text => String(text ?? '').trim());
    if (!items.length || messages.length < 2 || messages[0].role !== 'system') return messages;
    messages.splice(1, 0, { role: 'system', content: `${WORLD_INFO_HEADING}\n${items.join('\n\n')}` });
    return messages;
}

// Text-completion hosts take one string.
export function flattenRequest(messages) {
    return messages.map(message => String(message.content ?? '')).filter(text => text.trim()).join('\n\n');
}
