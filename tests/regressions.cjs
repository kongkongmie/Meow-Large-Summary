const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

function classicSource(file, seen = new Set()) {
    if (seen.has(file)) return '';
    seen.add(file);
    const text = readFileSync(file, 'utf8');
    const dependencies = [...text.matchAll(/^import .+ from ['"](.+)['"];$/gm)]
        .map(match => classicSource(path.resolve(path.dirname(file), match[1]), seen));
    return dependencies.join('\n') + '\n' + text.replace(/^import .+ from ['"].+['"];\r?\n/gm, '');
}
const source = classicSource(path.join(__dirname, '..', 'index.js'))
    .replace(/^export\s+/gm, '')
    .replace(/\bimport\.meta\.url/g, JSON.stringify('http://st.local/scripts/extensions/third-party/Meow-Large-Summary/index.js'));
const clone = value => structuredClone(value);

const STORE = 'meow-large-summary__store.json';

// 2.0: the extension's own store lives in user/files (static GET, POST
// /api/files/upload). World books are only read once, for the move.
// https://github.com/SillyTavern/SillyTavern/blob/release/src/endpoints/files.js
function fixture({ books = {}, active = [], characterId = '0', saveFails = false, store = null, settings = {} } = {}) {
    const files = new Map(Object.entries(clone(books)));
    let storeFile = store === null ? null : clone(store);
    let storeStatus = 200;
    let legacyStatus = 200;
    const cache = new Map();
    const activeNames = new Set(active);
    const calls = { save: 0, cachedLoad: 0, rawRead: 0, change: 0, metadata: 0, storeRead: 0 };
    let names = [];
    let options = [];
    let failSave = saveFails;
    let ignoreChanges = false;
    let readStatus = 200;
    const select = {
        dispatchEvent(event) {
            assert.equal(event.type, 'change');
            calls.change++;
            if (ignoreChanges) return;
            activeNames.clear();
            for (const option of options) if (option.selected) activeNames.add(option.textContent);
        },
    };
    const context = {
        characterId,
        groupId: undefined,
        characters: [{ name: '测试角色', avatar: 'test.png', chat: '角色存档' }],
        chatId: '当前存档',
        getCurrentChatId: () => '当前存档',
        chat: [{ mes: '已有聊天内容', is_user: false }],
        chatMetadata: {},
        extensionSettings: { auto_large_summary: { worldBookName: '大总结世界书', ...settings } },
        eventSource: { on() {} },
        eventTypes: { APP_READY: 'ready' },
        saveMetadata: async () => { calls.metadata++; },
        getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-TOKEN': 'fixture' }),
        updateWorldInfoList: async () => {
            names = [...files.keys()];
            options = names.map(name => ({ textContent: name, selected: activeNames.has(name), parentElement: select }));
        },
        getWorldInfoNames: () => [...names],
        loadWorldInfo: async name => {
            calls.cachedLoad++;
            if (!cache.has(name)) cache.set(name, clone(files.get(name) ?? { entries: {} }));
            return clone(cache.get(name));
        },
        saveWorldInfo: async (name, data, immediately) => {
            assert.equal(immediately, true);
            calls.save++;
            cache.set(name, clone(data));
            if (!failSave) files.set(name, clone(data));
        },
        executeSlashCommandsWithOptions() {
            throw new Error('Global activation must use the selector change event.');
        },
    };
    const sandbox = vm.createContext({
        window: { SillyTavern: { getContext: () => context }, dispatchEvent() {} },
        CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
        structuredClone, URL, AbortController, AbortSignal, location: { pathname: '/' }, TextEncoder, btoa, Response,
        document: {
            querySelectorAll(selector) {
                assert.equal(selector, '#world_info option');
                return options;
            },
            addEventListener() {},
        },
        Event,
        crypto: webcrypto,
        console,
        setTimeout,
        clearTimeout,
        fetch: async (url, request = {}) => {
            if (url === `/user/files/${STORE}`) {
                calls.storeRead++;
                if (storeStatus !== 200) return new Response('denied', { status: storeStatus });
                return storeFile === null ? new Response('Not found', { status: 404 }) : new Response(JSON.stringify(storeFile));
            }
            if (url === '/api/files/upload') {
                assert.equal(request.method, 'POST');
                assert.equal(request.headers['X-CSRF-TOKEN'], 'fixture');
                calls.save++;
                const body = JSON.parse(request.body);
                assert.equal(body.name, STORE);
                if (!failSave) storeFile = JSON.parse(Buffer.from(body.data, 'base64').toString('utf8'));
                return Response.json({ path: `user/files/${STORE}` });
            }
            assert.equal(url, '/api/worldinfo/get');
            assert.equal(request.method, 'POST');
            assert.equal(request.cache, 'no-cache');
            assert.equal(request.headers['X-CSRF-TOKEN'], 'fixture');
            calls.rawRead++;
            const { name } = JSON.parse(request.body);
            return Response.json(files.get(name) ?? { entries: {} }, { status: legacyStatus });
        },
    });
    vm.runInContext(source, sandbox, { filename: 'index.js' });
    sandbox.getSettings();
    return {
        sandbox, context, files, cache, activeNames, calls,
        store: () => clone(storeFile),
        setStore(value) { storeFile = clone(value); },
        failSave(value) { failSave = value; },
        ignoreChanges(value) { ignoreChanges = value; },
        storeStatus(value) { storeStatus = value; },
        legacyStatus(value) { legacyStatus = value; },
        listBooks() { return context.updateWorldInfoList(); },
    };
}

for (const characterId of ['0', 0, '1']) {
    test(`recognizes an open character chat with ID ${JSON.stringify(characterId)}`, async () => {
        const f = fixture({ characterId });
        if (characterId === '1') f.context.characters.push({ name: '另一角色', avatar: 'other.png' });
        const identity = f.sandbox.getCharacterAndChat();
        assert.equal(identity.chatId, '当前存档');
        const archive = await f.sandbox.ensureArchive();
        assert.ok(archive.archive.archiveId);
        assert.equal(f.calls.metadata, 1);
        assert.equal(f.sandbox.canSummarize(), true);
    });
}

test('uses chat getters and character chat names when chatId is empty', () => {
    const f = fixture();
    f.context.chatId = '';
    f.context.getCurrentChatId = () => '备用存档';
    assert.equal(f.sandbox.getCharacterAndChat().chatId, '备用存档');
    f.context.getCurrentChatId = () => '';
    assert.equal(f.sandbox.getCharacterAndChat().chatId, '角色存档');
});

test('rejects unset or invalid character IDs and group chats', () => {
    const f = fixture();
    for (const characterId of [undefined, null, '', ' ', false, -1, 'abc', '0.5', 99]) {
        f.context.characterId = characterId;
        assert.equal(f.sandbox.getCharacterAndChat(), null);
    }
    f.context.characterId = '0';
    f.context.groupId = 'group-chat';
    assert.equal(f.sandbox.getCharacterAndChat(), null);
});

function legacyEntry(uid, archiveId, content = `旧总结 ${archiveId}`) {
    return { uid, content, constant: false, disable: true, extensions: { auto_large_summary: {
        owner: 'auto_large_summary', storageVersion: 3, archiveId, cardKey: 'test.png', round: 1,
        records: [{ round: 1, content, coveredFrom: 0, coveredTo: 3 }], coveredTo: 3 } } };
}

test('creates an absent store once, even for concurrent requests, and never touches world books', async () => {
    const f = fixture();
    await Promise.all([f.sandbox.ensureStore(), f.sandbox.ensureStore(), f.sandbox.ensureStore()]);
    assert.equal(f.calls.save, 1);
    assert.deepEqual(f.store().entries, {});
    assert.equal(f.store().format, 'meow-large-summary-store');
    assert.equal(f.calls.rawRead, 0);
    assert.equal(f.calls.change, 0, 'no global world-book selection is changed');
});

test('preserves an existing store and does not report a save that never reached the server', async () => {
    const original = { format: 'meow-large-summary-store', version: 1, entries: { 7: legacyEntry(7, 'kept') } };
    const f = fixture({ store: original });
    const data = await f.sandbox.ensureStore();
    assert.equal(data.entries[7].content, '旧总结 kept');
    assert.equal(f.calls.save, 0);
    const g = fixture({ saveFails: true });
    await assert.rejects(g.sandbox.ensureStore(), /没有确认创建/);
    g.failSave(false);
    await g.sandbox.ensureStore();
    assert.ok(g.store());
});

test('surfaces store read errors and malformed files without overwriting', async () => {
    const f = fixture({ store: { format: 'meow-large-summary-store', version: 1, entries: {} } });
    f.storeStatus(403);
    await assert.rejects(f.sandbox.ensureStore(), /HTTP 403/);
    f.storeStatus(200);
    f.setStore({ format: 'meow-large-summary-store', entries: [] });
    await assert.rejects(f.sandbox.ensureStore(), /格式无效/);
    f.setStore({ something: 'else' });
    await assert.rejects(f.sandbox.ensureStore(), /格式无效/);
    assert.equal(f.calls.save, 0);
});

test('the one-time move copies every archive out of the old book, leaves the book untouched and never runs twice', async () => {
    const book = { entries: { 0: legacyEntry(0, 'a'), 1: legacyEntry(1, 'b'), 2: legacyEntry(2, 'b', '同档旧格式第二条'),
        3: { uid: 3, content: '手写条目', disable: false }, 4: legacyEntry(4, 'removed'), 5: legacyEntry(5, 'newer') } };
    const store = { format: 'meow-large-summary-store', version: 1, deleted: { removed: '2026-12-01' },
        entries: { 0: legacyEntry(0, 'newer', '另一台设备已经搬过、又更新过的版本') } };
    const f = fixture({ books: { '大总结世界书': book }, store });
    await f.listBooks();
    await f.sandbox.ensureLegacyMigration();
    const moved = Object.values(f.store().entries);
    const ids = moved.map(entry => entry.extensions.auto_large_summary.archiveId).sort();
    assert.deepEqual(ids, ['a', 'b', 'b', 'newer'], 'both entries of an old multi-entry archive come along; hand-written and removed ones do not');
    assert.equal(moved.find(entry => entry.extensions.auto_large_summary.archiveId === 'newer').content, '另一台设备已经搬过、又更新过的版本');
    assert.ok(moved.every(entry => entry.disable === true && entry.constant === false));
    assert.deepEqual(f.files.get('大总结世界书'), book, 'the old book is left as a backup');
    const setting = f.context.extensionSettings.auto_large_summary.legacyMigration;
    assert.equal(setting.from, '大总结世界书');
    assert.equal(setting.count, 2);
    const saves = f.calls.save;
    const reads = f.calls.rawRead;
    await f.sandbox.ensureLegacyMigration();
    assert.equal(f.calls.save, saves);
    assert.equal(f.calls.rawRead, reads);
});

test('without an old book the move only records that it is done', async () => {
    const f = fixture();
    await f.listBooks();
    await f.sandbox.ensureLegacyMigration();
    assert.deepEqual(clone(f.context.extensionSettings.auto_large_summary.legacyMigration).from, null);
    assert.equal(f.calls.save, 0);
    assert.equal(f.calls.rawRead, 0);
});

test('a failed move keeps the old book, retries later and holds sends only for chats with nothing to inject', async () => {
    const f = fixture({ books: { '大总结世界书': { entries: { 0: legacyEntry(0, 'a') } } } });
    await f.listBooks();
    f.legacyStatus(500);
    await f.sandbox.ensureLegacyMigration();
    assert.equal(f.context.extensionSettings.auto_large_summary.legacyMigration, undefined);
    assert.equal(f.calls.save, 0);
    const archive = (await f.sandbox.ensureArchive()).archive;
    archive.round = 1;
    assert.match(f.sandbox.memoryBlockReason(), /还没搬完/);
    archive.memoryBackup = { archiveId: archive.archiveId, content: '聊天文件里的副本' };
    assert.equal(f.sandbox.memoryBlockReason(), '', 'a chat with its own copy keeps working');
    f.legacyStatus(200);
    await f.sandbox.ensureLegacyMigration();
    assert.equal(f.context.extensionSettings.auto_large_summary.legacyMigration.count, 1);
});

test('UI version matches the extension manifest', () => {
    const f = fixture();
    const manifest = JSON.parse(readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
    assert.equal(vm.runInContext('EXTENSION_VERSION', f.sandbox), manifest.version);
});
