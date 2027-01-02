import test from 'node:test';
import assert from 'node:assert/strict';
import {mergeDatasets, sliceDataset, stableChatId, recordBusinessDate} from '../workbench/history-core.js';

function row(id, date, key = 'chat-' + id, extra = {}) {
    return {'明细记录ID': id, '聊天键': key, '开始时间': date + 'T10:00:00+08:00',
        '客服显示名': '客服A', '采集状态': key ? 'success' : 'no_chat_key', ...extra};
}
function message(key, id, date, text = '请问多久发货', extra = {}) {
    return {chat_key: key, global_message_id: id, text, timestamp: date + 'T10:00:00+08:00',
        consultation_date: date, date, sender_role: 'buyer', ...extra};
}
function fixture({id = 'source1', start = '2026-11-10', end = '2026-11-11', page = 'reception', rows, chats, complete = true, shop = 'shop1'} = {}) {
    const records = rows || [row('record1', start, 'chat1')];
    const conversations = chats || [...new Set(records.map(r => r['聊天键']).filter(Boolean))].map((key, i) => {
        const date = records.find(r => r['聊天键'] === key)['开始时间'].slice(0, 10);
        return {id: 'C' + String(i + 1).padStart(4, '0'), key, date, staff: '客服A', categories: [page],
            messages: [message(key, 'm1', date)], topics: ['发货与到货'], preview: '请问多久发货'};
    });
    return {version: 1, historyId: id, shop, start, end, importedAt: '2026-12-01T10:00:00Z',
        batches: [{manifest: {page_key: page, shop_id: shop, batch_id: 'batch-' + id, query_start_date: start,
            query_end_date: end, complete, platform_record_count: records.length}, records}], chats: conversations, warnings: []};
}

function deepFreeze(value) {
    if (value && typeof value === 'object') { Object.freeze(value); Object.values(value).forEach(deepFreeze); }
    return value;
}

test('overlapping exports deduplicate records/messages while preserving actual coverage', () => {
    const first = fixture();
    const next = fixture({id: 'source2', start: '2026-11-11', end: '2026-11-12', rows: [row('record1', '2026-11-10', 'chat1'), row('record2', '2026-11-12', 'chat2')]});
    const data = mergeDatasets([first, next]);
    assert.equal(data.isMergedHistory, true);
    assert.equal(data.batches.length, 1);
    assert.equal(data.batches[0].records.length, 2);
    assert.equal(data.chats.length, 2);
    assert.equal(data.messageCount, 2);
    assert.equal(data.mergeStats.duplicateRecords, 1);
    assert.equal(data.mergeStats.duplicateMessages, 1);
    assert.equal(data.mergeStats.changedRecords, 0);
    assert.deepEqual(data.coverageDaysByCategory.reception, ['2026-11-10', '2026-11-11', '2026-11-12']);
    assert.equal(data.batches[0].manifest.platform_record_count, null);
    assert.equal(data.batches[0].manifest.aggregation, 'deduplicated_history');
    assert.deepEqual(data.batches[0].recordSources.record1, ['source1', 'source2']);
    assert.deepEqual(data.messageSources[JSON.stringify(['chat1', 'm1'])], ['source1', 'source2']);
    assert.equal(data.sources.length, 2);
});

test('later imports override changed content and record unique changes plus change events', () => {
    const first = fixture();
    const next = fixture({id: 'source2'});
    next.batches[0].records[0]['客服显示名'] = '客服B';
    next.chats[0].messages[0].text = '请问这个尺寸适合吗';
    const final = structuredClone(next);
    final.historyId = 'source3';
    final.chats[0].messages[0].text = '请问价格能优惠吗';
    const merged = mergeDatasets([first, next, final]);
    assert.equal(merged.batches[0].records[0]['客服显示名'], '客服B');
    assert.equal(merged.chats[0].messages[0].text, '请问价格能优惠吗');
    assert.equal(merged.mergeStats.changedRecords, 1);
    assert.equal(merged.mergeStats.changedMessages, 1);
    assert.equal(merged.mergeStats.messageChangeEvents, 2);
    assert.ok(merged.chats[0].topics.includes('价格优惠'));
    assert.ok(!merged.chats[0].topics.includes('发货与到货'));
});

test('transport/batch metadata changes are not counted as changed message content', () => {
    const first = fixture(), next = fixture({id: 'source2'});
    Object.assign(first.chats[0].messages[0], {id: 'batch1|msg', batch_id: 'batch1', query_start_date: '2026-11-10'});
    Object.assign(next.chats[0].messages[0], {id: 'batch2|msg', batch_id: 'batch2', query_start_date: '2026-11-01'});
    assert.equal(mergeDatasets([first, next]).mergeStats.changedMessages, 0);
});

test('record IDs are scoped by category; messages retain all applicable categories only once', () => {
    const reception = fixture(), lost = fixture({id: 'lost-source', page: 'lost'});
    const merged = mergeDatasets([reception, lost]);
    assert.equal(merged.batches.length, 2);
    assert.equal(merged.mergeStats.uniqueRecords, 2);
    assert.equal(merged.messageCount, 1);
    assert.deepEqual(merged.chats[0].categories, ['reception', 'lost']);
    assert.equal(merged.batches[0].records[0]['明细记录ID'], merged.batches[1].records[0]['明细记录ID']);
});

test('stable chat IDs survive additional imports, array reorder and date slicing', () => {
    const first = fixture(), other = fixture({id: 'other', rows: [row('new', '2026-11-11', 'aaa')]});
    const a = mergeDatasets([first]), b = mergeDatasets([other, first]);
    const id = a.chats[0].id;
    assert.equal(id, stableChatId('chat1'));
    assert.equal(b.chats.find(chat => chat.key === 'chat1').id, id);
    assert.equal(sliceDataset(b, '2026-11-10', '2026-11-10').chats[0].id, id);
    assert.ok(a.sourceAliases.some(alias => alias.originalId === 'C0001' && alias.chatId === id));
});

test('coverage gaps, incomplete queries and missing categories are never invented as collected days', () => {
    const first = fixture({start: '2026-11-01', end: '2026-11-02'});
    const late = fixture({id: 'late', start: '2026-11-05', end: '2026-11-06', complete: false});
    const data = mergeDatasets([first, late]);
    assert.deepEqual(data.coverageDays, ['2026-11-01', '2026-11-02']);
    assert.deepEqual(data.observedDays, ['2026-11-01', '2026-11-02', '2026-11-05', '2026-11-06']);
    assert.equal(Object.hasOwn(data.coverageDaysByCategory, 'transaction'), false);
    assert.deepEqual(data.coverageRanges, [{start: '2026-11-01', end: '2026-11-02'}]);
    const gap = sliceDataset(data, '2026-11-03', '2026-11-04');
    assert.equal(gap.batches.length, 0);
    assert.deepEqual(gap.coverageDays, []);
    assert.equal(gap.messageCount, 0);
});

test('empty but complete category remains available as a known-zero covered category', () => {
    const data = fixture({rows: [], chats: []});
    const result = sliceDataset(mergeDatasets([data]), data.start, data.end);
    assert.equal(result.batches.length, 1);
    assert.equal(result.batches[0].records.length, 0);
    assert.equal(result.batches[0].manifest.complete, true);
    assert.equal(result.coverageDaysByCategory.reception.length, 2);
});

test('business dates preserve transaction and quality fields, independent from chat date', () => {
    assert.equal(recordBusinessDate({'订单创建时间': '2026-12-01T00:00:00+08:00', '付款时间': '2026-12-02T00:00:00+08:00'}, 'transaction', '2026-11-30'), '2026-12-01');
    assert.equal(recordBusinessDate({'邀评时间': '2026-12-03T00:00:00+08:00', '服务时间': '2026-12-01T00:00:00+08:00'}, 'quality'), '2026-12-03');
    const data = fixture({page: 'transaction', start: '2026-11-30', end: '2026-12-02', rows: [row('order1', '2026-11-30', 'chat1', {'订单创建时间': '2026-12-01T12:00:00+08:00'})]});
    const merged = mergeDatasets([data]);
    assert.equal(merged.batches[0].recordDates.order1, '2026-12-01');
    const slice = sliceDataset(merged, '2026-12-01', '2026-12-01');
    assert.equal(slice.batches[0].records.length, 1);
    assert.equal(slice.chats.length, 0);
    assert.equal(slice.messageCount, 0);
});

test('cross-month, cross-year and leap-day selections preserve exact calendar coverage', () => {
    const first = fixture({start: '2026-12-30', end: '2026-12-31'});
    const next = fixture({id: 'new-year', start: '2027-01-01', end: '2027-01-02', rows: [row('new', '2027-01-02')]});
    const merged = mergeDatasets([first, next]);
    assert.deepEqual(merged.coverageRanges, [{start: '2026-12-30', end: '2027-01-02'}]);
    assert.equal(sliceDataset(merged, '2026-12-31', '2027-01-01').coverageDays.length, 2);
    const leap = mergeDatasets([fixture({start: '2024-02-28', end: '2024-03-01'})]);
    assert.ok(leap.coverageDays.includes('2024-02-29'));
    assert.throws(() => sliceDataset(leap, '2026-02-30', '2026-03-01'), /日期/);
    assert.throws(() => sliceDataset(leap, '2026-02-01', '2026-01-01'), /日期/);
});

test('merge and slice leave deeply frozen original datasets unchanged', () => {
    const first = fixture(), next = fixture({id: 'source2'});
    const before = JSON.stringify([first, next]);
    deepFreeze(first); deepFreeze(next);
    const merged = mergeDatasets([first, next]);
    const snapshot = JSON.stringify(merged);
    deepFreeze(merged);
    const selected = sliceDataset(merged, first.start, first.end);
    selected.batches[0].records[0]['客服显示名'] = '改动仅限结果';
    assert.equal(JSON.stringify([first, next]), before);
    assert.equal(JSON.stringify(merged), snapshot);
});

test('cross-shop and invalid identifiers are rejected before merging', () => {
    assert.throws(() => mergeDatasets([fixture(), fixture({shop: 'shop2'})]), /不同店铺/);
    assert.throws(() => mergeDatasets([]), /至少/);
    const bad = fixture(); bad.batches[0].records[0]['明细记录ID'] = '';
    assert.throws(() => mergeDatasets([bad]), /记录ID/);
    const invalid = fixture(); invalid.chats[0].messages[0].chat_key = 'wrong';
    assert.throws(() => mergeDatasets([invalid]), /关联/);
});

test('duplicate snapshot import does not duplicate provenance manifests or add false changes', () => {
    const data = fixture();
    const merged = mergeDatasets([data, data]);
    assert.equal(merged.sources.length, 1);
    assert.equal(merged.batches[0].sourceManifests.length, 1);
    assert.equal(merged.mergeStats.changedRecords, 0);
    assert.equal(merged.mergeStats.changedMessages, 0);
});

test('a derived view can be rebuilt without inventing a synthetic source or losing original provenance', () => {
    const original = mergeDatasets([fixture(), fixture({id: 'source2'})]);
    const rebuilt = mergeDatasets([original]);
    assert.deepEqual(rebuilt.sources, original.sources);
    assert.deepEqual(rebuilt.batches[0].recordSources, original.batches[0].recordSources);
    assert.deepEqual(rebuilt.messageSources, original.messageSources);
    assert.deepEqual(rebuilt.sourceAliases, original.sourceAliases);
});

test('silent/unlinked records survive merging and slicing without fabricated conversations', () => {
    const data = fixture({rows: [row('silent', '2026-11-10', '', {'采集状态': 'silent_no_chat'})], chats: []});
    const slice = sliceDataset(mergeDatasets([data]), '2026-11-10', '2026-11-10');
    assert.equal(slice.batches[0].records.length, 1);
    assert.equal(slice.chats.length, 0);
    assert.equal(slice.messageCount, 0);
});

test('records with unknown business dates stay in the library but are excluded from date slices', () => {
    const data = fixture({rows: [row('unknown', '', '')], chats: []});
    data.batches[0].records[0]['开始时间'] = '';
    const merged = mergeDatasets([data]);
    assert.equal(merged.batches[0].records.length, 1);
    assert.equal(merged.batches[0].recordDates.unknown, '');
    assert.ok(merged.warnings.some(warning => warning.includes('业务日期')));
    assert.equal(sliceDataset(merged, data.start, data.end).batches[0].records.length, 0);
});

test('cross-month payments are separate from current-month order creation and messages',()=>{
  const t=fixture({page:'transaction',rows:[row('id','2026-11-10','a',{'订单创建时间':'2026-11-10 22:00:00','付款时间':'2026-11-11 01:00:00'})]});
  const report=sliceDataset(t,'2026-11-11','2026-11-11');
  assert.equal(report.paymentCarryIn.length,1);
  assert.equal(report.batches[0].records.length,0);assert.equal(report.chats.length,0);
});
test('overlapping product status and case edits keep newer row even when imported in reverse order',()=>{
  for(const page of ['product','after_sale']){
    const src=(id,stamp)=>fixture({id,page,rows:[row(id,'2026-11-10','k',{'商品ID':'sku','结束时间':'2026-11-10 10:01:00','售后单ID':'cid','咨询状态代码':stamp})]});
    const a=src('old',1),b=src('new',2);
    a.batches[0].manifest.exported_at='2026-12-10T10:00:00Z';
    b.batches[0].manifest.exported_at='2027-01-01T10:00:00Z';
    for(const ds of [[a,b],[b,a]]){
      const batch=mergeDatasets(ds).batches[0];
      assert.deepEqual(batch.records.map(r=>r['明细记录ID']),['new']);
      assert.equal(batch.recordSources.new.length,2);
    }
  }
});
