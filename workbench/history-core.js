import {PAGES, TOPICS, isPlatformMessage,localISO,paidTime} from './core.js';

// History is a derived view. The original ZIP snapshots remain the source of truth.
const DAY = 86400000;
const MESSAGE_META = new Set(['id', 'batch_id', 'query_date', 'query_start_date', 'query_end_date', 'source', 'captured_at', 'source_batch_id']);
const clone = value => structuredClone(value);
const unique = values => [...new Set(values)];
const byText = (a, b) => String(a).localeCompare(String(b));

function hash(value) {
    let result = 0xcbf29ce484222325n;
    for (let i = 0; i < value.length; i++) {
        result = BigInt.asUintN(64, (result ^ BigInt(value.charCodeAt(i))) * 0x100000001b3n);
    }
    return result.toString(16).padStart(16, '0');
}

export function stableChatId(key) {
    if (typeof key !== 'string' || !key) throw Error('聊天键不能为空');
    return 'C' + hash(key);
}

function validDate(value) {
    if (typeof value !== 'string') return '';
    let date = value.slice(0, 10);
    if (/^20\d{6}$/.test(value)) date = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
    if (!/^20\d\d-\d\d-\d\d$/.test(date)) return '';
    const time = Date.parse(date + 'T00:00:00Z');
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? date : '';
}

function datesBetween(start, end, limit = 3660) {
    if (!validDate(start) || !validDate(end) || start > end) throw Error('历史日期范围无效');
    const result = [];
    for (let time = Date.parse(start + 'T00:00:00Z'), last = Date.parse(end + 'T00:00:00Z'); time <= last; time += DAY) {
        result.push(new Date(time).toISOString().slice(0, 10));
        if (result.length > limit) throw Error(`历史日期范围超过 ${limit} 天`);
    }
    return result;
}

export function recordBusinessDate(row, page, fallback = '') {
    const candidates = page === 'transaction'
        ? [row['订单创建时间'], row['付款时间'], row['开始时间'], row['咨询日期'], fallback]
        : page === 'quality'
            ? [row['邀评时间'], row['服务时间'], row['开始时间'], row['咨询日期'], fallback]
            : [row['开始时间'], row['咨询日期'], fallback];
    return candidates.map(validDate).find(Boolean) || '';
}

function canonical(value, excluded = new Set()) {
    if (Array.isArray(value)) return '[' + value.map(item => canonical(item)).join(',') + ']';
    if (value && typeof value === 'object') {
        return '{' + Object.keys(value).filter(key => !excluded.has(key)).sort()
            .map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
    }
    return JSON.stringify(value);
}

function sourceDescriptor(data) {
    const importedAt = data.importedAt || '';
    const id = data.historyId || data.sourceId || data.id || 'D' + hash(canonical({
        shop: data.shop, start: data.start, end: data.end, importedAt,
        batches: data.batches.map(batch => batch.manifest?.batch_id || batch.manifest?.page_key)
    }));
    return {id: String(id), shop: data.shop, start: data.start, end: data.end, importedAt,
        label: data.label || data.fileName || '', fileName: data.fileName || ''};
}

function sourceManifests(data, batch, fallbackSource) {
    if (Array.isArray(batch.sourceManifests)) return clone(batch.sourceManifests);
    const manifest = clone(batch.manifest);
    const start = manifest.query_start_date || data.start;
    const end = manifest.query_end_date || data.end;
    const observedDays = datesBetween(start, end);
    return [{sourceId: fallbackSource.id, manifest, observedDays,
        coverageDays: manifest.complete === true ? [...observedDays] : []}];
}

function ranges(days) {
    const result = [];
    for (const day of [...days].sort()) {
        const previous = result[result.length - 1];
        if (previous && Date.parse(day + 'T00:00:00Z') - Date.parse(previous.end + 'T00:00:00Z') === DAY) previous.end = day;
        else result.push({start: day, end: day});
    }
    return result;
}

function finalize({shop, start, end, categories, chats, messages, sources, aliases, warnings, stats, importedAt}) {
    const chatIds = new Map();
    const linked = new Map();
    const recordLinks = new Map();
    for (const [page, category] of categories) {
        for (const entry of category.records.values()) {
            const {row} = entry;
            const key = row['聊天键'];
            if (key) {
                if (!linked.has(key)) linked.set(key, new Set());
                linked.get(key).add(page);
                if (!recordLinks.has(key)) recordLinks.set(key, []);
                recordLinks.get(key).push(entry);
            }
        }
    }
    const groupedMessages = new Map();
    for (const entry of messages.values()) {
        const key = entry.message.chat_key;
        if (!linked.has(key)) continue;
        if (!groupedMessages.has(key)) groupedMessages.set(key, []);
        groupedMessages.get(key).push(clone(entry.message));
    }
    const outputChats = [...linked].sort(([a], [b]) => byText(a, b)).map(([key, pages]) => {
        const metadata = chats.get(key) || {};
        const id = stableChatId(key);
        if (chatIds.has(id) && chatIds.get(id) !== key) throw Error('稳定聊天标识冲突，已停止合并');
        chatIds.set(id, key);
        const items = (groupedMessages.get(key) || []).sort((a, b) =>
            byText(a.timestamp || a.timestamp_raw || '', b.timestamp || b.timestamp_raw || '') || byText(a.global_message_id, b.global_message_id));
        const recordEntries = recordLinks.get(key);
        const date = validDate(metadata.date) || items.map(item => validDate(item.consultation_date) || validDate(item.date)).find(Boolean)
            || recordEntries.map(entry => entry.date).find(Boolean) || '';
        const staffRow = recordEntries[recordEntries.length - 1]?.row || {};
        const topics = TOPICS.filter(([, terms]) => items.some(message => message.sender_role === 'buyer' && !isPlatformMessage(message)
            && terms.some(term => message.text?.includes(term)))).map(([name]) => name);
        const {messages: oldMessages, records: oldRecords, sourceIds: oldSources, ...cleanMetadata} = metadata;
        return {...clone(cleanMetadata), key, id, date,
            staff: metadata.staff || staffRow['客服显示名'] || staffRow['客服账号'] || '未标明',
            categories: Object.keys(PAGES).filter(page => pages.has(page)), messages: items, topics,
            preview: items.find(message => message.sender_role === 'buyer' && message.text?.trim())?.text || items[0]?.text || '平台返回空聊天',
            sourceIds: unique(recordEntries.flatMap(entry => entry.sourceIds))};
    });
    const chatMap = new Map(outputChats.map(chat => [chat.key, chat]));
    const batches = Object.keys(PAGES).filter(page => categories.has(page)).map(page => {
        const category = categories.get(page);
        const entries = [...category.records].sort(([a], [b]) => byText(a, b));
        const observedDays = [...category.observedDays].sort();
        const coverageDays = [...category.coverageDays].sort();
        const categoryChats = unique(entries.map(([, entry]) => entry.row['聊天键']).filter(Boolean)).map(key => chatMap.get(key));
        const complete = category.sourceManifests.length > 0 && category.sourceManifests.every(source => source.manifest.complete === true);
        return {manifest: {page_key: page, shop_id: shop, source: 'history_unique_records', batch_status: 'history_merged',
            batch_id: 'history_' + hash(shop + '\u001f' + page), query_start_date: observedDays[0] || start,
            query_end_date: observedDays[observedDays.length - 1] || end, query_params: {},
            saved_consultation_count: entries.length, platform_record_count: null,
            unique_chat_count: categoryChats.length, saved_message_count: categoryChats.reduce((sum, chat) => sum + chat.messages.length, 0),
            complete, aggregation: 'deduplicated_history',
            note: '历史去重视图；平台原始记录数与查询条件见sourceManifests，不能将本清单当作原平台在线对账'},
            records: entries.map(([, entry]) => clone(entry.row)),
            recordDates: Object.fromEntries(entries.map(([id, entry]) => [id, entry.date])),
            recordSources: Object.fromEntries(entries.map(([id, entry]) => [id, [...entry.sourceIds]])),
            coverageDays, observedDays, coverageRanges: ranges(coverageDays),
            sourceManifests: clone(category.sourceManifests)};
    });
    const coverageDaysByCategory = Object.fromEntries(batches.map(batch => [batch.manifest.page_key, batch.coverageDays]));
    const observedDaysByCategory = Object.fromEntries(batches.map(batch => [batch.manifest.page_key, batch.observedDays]));
    const messageCount = outputChats.reduce((sum, chat) => sum + chat.messages.length, 0);
    return {version: 2, isMergedHistory: true, shop, start, end, importedAt,
        batches, chats: outputChats, messageCount, warnings: unique(warnings), sources: clone([...sources.values()]),
        messageSources: Object.fromEntries([...messages].filter(([, entry]) => linked.has(entry.message.chat_key))
            .map(([key, entry]) => [key, [...(entry.sourceIds || [])]])),
        sourceAliases: clone([...aliases.values()].filter(alias => chatMap.has(alias.chatKey))),
        coverageDaysByCategory, observedDaysByCategory,
        coverageDays: unique(batches.flatMap(batch => batch.coverageDays)).sort(),
        observedDays: unique(batches.flatMap(batch => batch.observedDays)).sort(),
        coverageRanges: ranges(unique(batches.flatMap(batch => batch.coverageDays))),
        mergeStats: {...stats, uniqueRecords: batches.reduce((sum, batch) => sum + batch.records.length, 0), uniqueMessages: messageCount}};
}

/** Later array entries override the same category+record ID or chat key+message ID. */
// Some exports assign a new record ID when a consultation status or a source number changes.
function stableBusinessKey(page,row){
    const fields=page==='product'?['聊天键','商品ID','开始时间','结束时间']:
        page==='after_sale'?['售后单ID']:
        page==='transaction'?['订单ID','商品ID','买家匿名ID']:null;
    if(!fields||!fields.every(k=>row[k]&& !['-','—','0'].includes(row[k])))return null;
    return JSON.stringify(fields.map(k=>row[k]));
}

export function mergeDatasets(datasets) {
    if (!Array.isArray(datasets) || !datasets.length) throw Error('请先选择至少一份历史数据');
    const shop = datasets[0]?.shop;
    if (!shop || datasets.some(data => data?.shop !== shop)) throw Error('不能合并不同店铺的数据');
    const categories = new Map(), chats = new Map(), messages = new Map(), sources = new Map(), aliases = new Map();
    const warnings = [], changedRecords = new Set(), changedMessages = new Set();
    const stats = {inputDatasets: datasets.length, inputRecords: 0, inputMessages: 0,
        duplicateRecords: 0, duplicateMessages: 0, changedRecords: 0, changedMessages: 0, recordChangeEvents: 0, messageChangeEvents: 0};
    let start = datasets[0].start, end = datasets[0].end;
    for (const data of datasets) {
        if (!Array.isArray(data.batches) || !Array.isArray(data.chats)) throw Error('历史数据结构无效');
        datesBetween(data.start, data.end);
        if (data.start < start) start = data.start;
        if (data.end > end) end = data.end;
        const fallbackSource = sourceDescriptor(data);
        for (const source of data.sources?.length ? data.sources : [fallbackSource]) sources.set(String(source.id), clone(source));
        warnings.push(...(data.warnings || []));
        const inputChats = new Map();
        for (const chat of data.chats) {
            if (typeof chat.key !== 'string' || !chat.key || inputChats.has(chat.key)) throw Error('单份历史数据存在无效或重复聊天键');
            inputChats.set(chat.key, chat);
            const {messages: oldMessages, records: oldRecords, ...metadata} = chat;
            chats.set(chat.key, {...clone(metadata), date: validDate(chat.date) || chats.get(chat.key)?.date || ''});
            const alias = {sourceId: fallbackSource.id, originalId: chat.id || '', chatKey: chat.key, chatId: stableChatId(chat.key)};
            if (!data.isMergedHistory) aliases.set(JSON.stringify([alias.sourceId, alias.originalId, alias.chatKey]), alias);
            for (const message of chat.messages || []) {
                if (message.chat_key !== chat.key || !message.global_message_id || typeof message.text !== 'string') throw Error('历史消息缺少有效标识或聊天关联');
                stats.inputMessages++;
                const key = JSON.stringify([chat.key, message.global_message_id]);
                const old = messages.get(key);
                if (old) {
                    stats.duplicateMessages++;
                    if (canonical(old.message, MESSAGE_META) !== canonical(message, MESSAGE_META)) { changedMessages.add(key); stats.messageChangeEvents++; }
                }
                const messageSources = data.messageSources?.[key] || [fallbackSource.id];
                messages.set(key, {message: clone(message), sourceIds: unique([...(old?.sourceIds || []), ...messageSources])});
            }
        }
        for (const alias of data.sourceAliases || []) aliases.set(JSON.stringify([alias.sourceId, alias.originalId, alias.chatKey]), clone(alias));
        for (const batch of data.batches) {
            const page = batch.manifest?.page_key;
            if (!Object.hasOwn(PAGES, page) || !Array.isArray(batch.records)) throw Error('历史类别或明细结构无效');
            let category = categories.get(page);
            if (!category) { category = {records: new Map(), observedDays: new Set(), coverageDays: new Set(), sourceManifests: []}; categories.set(page, category); }
            for (const source of sourceManifests(data, batch, fallbackSource)) {
                if (!category.sourceManifests.some(existing => canonical(existing) === canonical(source))) category.sourceManifests.push(source);
                for (const day of source.observedDays || []) if (validDate(day)) category.observedDays.add(day);
                for (const day of source.coverageDays || []) if (validDate(day)) category.coverageDays.add(day);
            }
            const identity=category.businessKeys??=new Map();
            const stamp=batch.manifest.exported_at||data.importedAt||'';
            const seen=new Set();
            for (const row of batch.records) {
                const id = row['明细记录ID'];
                if (typeof id !== 'string' || !id) throw Error('历史明细缺少记录ID');
                stats.inputRecords++;
                const business=stableBusinessKey(page,row);
                const prior=business?identity.get(business):undefined;
                const previous=category.records.has(id)?id:prior;
                const old=category.records.get(previous);
                if(business){
                    // Do not merge two rows that coexist in the same export.
                    if(seen.has(business)&&previous!==id)identity.set(business,null);
                    else if(prior!==null)identity.set(business,id);
                    seen.add(business);
                }
                const matching=old&&(previous===id||identity.get(business)===id);
                if(matching&&previous!==id)category.records.delete(previous);
                if (matching) {
                    stats.duplicateRecords++;
                    if (canonical(old.row) !== canonical(row)) { changedRecords.add(JSON.stringify([page, id])); stats.recordChangeEvents++; }
                }
                const fallback = inputChats.get(row['聊天键'])?.date || batch.recordDates?.[id] || '';
                const date = recordBusinessDate(row, page, fallback);
                const rowSources = batch.recordSources?.[id] || [fallbackSource.id];
                const sourceIds=unique([...(matching?old.sourceIds:[]),...rowSources]);
                if(matching&&stamp&&old.stamp&&Date.parse(stamp)<Date.parse(old.stamp)){
                    category.records.set(previous,{...old,sourceIds});
                    if(business)identity.set(business,previous);
                }else category.records.set(id,{row:clone(row),date,sourceIds,stamp});
                if (!date) warnings.push(`${PAGES[page]}存在无法确定业务日期的记录，日期截取时将排除`);
            }
        }
    }
    datesBetween(start, end);
    stats.changedRecords = changedRecords.size;
    stats.changedMessages = changedMessages.size;
    return finalize({shop, start, end, categories, chats, messages, sources, aliases, warnings, stats,
        importedAt: datasets[datasets.length - 1].importedAt || ''});
}

/** Slice records by their category business date, conversations by consultation date. */
export function sliceDataset(data, start, end) {
    datesBetween(start, end, 366);
    const merged = data.isMergedHistory ? data : mergeDatasets([data]);
    const inside = date => Boolean(date) && date >= start && date <= end;
    const categories = new Map(), chats = new Map(), messages = new Map();
    const chatMap = new Map(merged.chats.map(chat => [chat.key, chat]));
    for (const batch of merged.batches) {
        const page = batch.manifest.page_key;
        const observedDays = batch.observedDays.filter(inside);
        const coverageDays = batch.coverageDays.filter(inside);
        const records = new Map();
        for (const row of batch.records) {
            const id = row['明细记录ID'];
            const date = batch.recordDates[id] || recordBusinessDate(row, page, chatMap.get(row['聊天键'])?.date || '');
            if (inside(date)) records.set(id, {row: clone(row), date, sourceIds: [...(batch.recordSources[id] || [])]});
        }
        if (!records.size && !observedDays.length) continue;
        categories.set(page, {records, observedDays: new Set(observedDays), coverageDays: new Set(coverageDays),
            sourceManifests: batch.sourceManifests.filter(source => source.observedDays.some(inside)).map(source => ({...clone(source),
                observedDays: source.observedDays.filter(inside), coverageDays: source.coverageDays.filter(inside)}))});
    }
    for (const chat of merged.chats) {
        // A record can belong to this period while its associated consultation is older.
        // Retain the record, but do not pull an out-of-period conversation into analysis.
        if (!inside(chat.date)) continue;
        chats.set(chat.key, clone(chat));
        for (const message of chat.messages) {
            const key = JSON.stringify([chat.key, message.global_message_id]);
            messages.set(key, {message: clone(message), sourceIds: [...(merged.messageSources?.[key] || [])]});
        }
    }
    const result = finalize({shop: merged.shop, start, end, categories, chats, messages,
        sources: new Map(merged.sources.map(source => [source.id, source])),
        aliases: new Map(merged.sourceAliases.map(alias => [JSON.stringify([alias.sourceId, alias.originalId, alias.chatKey]), alias])),
        warnings: [...merged.warnings], stats: {...merged.mergeStats}, importedAt: merged.importedAt});
    // Keep creation-date records untouched; bring prior orders into the payment ledger only.
    const sales=merged.batches.find(b=>b.manifest.page_key==='transaction');
    const carry=[...(sales?.records||[]),...(merged.paymentCarryIn||[])].filter(row=>
        !inside(recordBusinessDate(row,'transaction'))&&inside(localISO(paidTime(row)).slice(0,10)));
    if(carry.length)result.paymentCarryIn=carry.map(row=>clone(row));
    // finalize makes empty conversation placeholders for record keys. Remove those
    // whose known consultation date lies outside the selected period.
    const excluded = new Set(merged.chats.filter(chat => !inside(chat.date)).map(chat => chat.key));
    result.chats = result.chats.filter(chat => !excluded.has(chat.key));
    result.messageCount = result.chats.reduce((sum, chat) => sum + chat.messages.length, 0);
    result.mergeStats.uniqueMessages = result.messageCount;
    for (const batch of result.batches) {
        const keys = new Set(batch.records.map(row => row['聊天键']).filter(Boolean));
        const linked = result.chats.filter(chat => keys.has(chat.key));
        batch.manifest.unique_chat_count = linked.length;
        batch.manifest.saved_message_count = linked.reduce((sum, chat) => sum + chat.messages.length, 0);
    }
    const includedChats = new Set(result.chats.map(chat => chat.key));
    result.sourceAliases = result.sourceAliases.filter(alias => includedChats.has(alias.chatKey));
    result.messageSources = Object.fromEntries(Object.entries(result.messageSources).filter(([key]) => includedChats.has(JSON.parse(key)[0])));
    result.sliceRange = {start, end};
    return result;
}
