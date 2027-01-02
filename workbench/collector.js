// Local Chrome MAIN-world integration of the user-provided collector.
// Original authorship and redistribution license remain unconfirmed.
// ==UserScript==
// @name         生意参谋绩效聊天自动导出器（新手引导版）
// @namespace    local://sycm-product-chat-exporter
// @version      2.1.1-beta.1
// @description  4步导出绩效与聊天：读取范围、加入队列、运行采集、下载ZIP；六类状态可见，数据仅保存本机
// @author       internal
// @match        https://sycm.taobao.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function (root, factory) {
    'use strict';

    // This file integrates the user's supplied script for local use.
    // Upstream authorship/license has not been independently confirmed.
    if (root && root.document) {
        const path = String(root.location.pathname || '').replace(/\/+$/, '');
        if (root.location.hostname !== 'sycm.taobao.com' || path !== '/qos/service/frame/performance/detail/new') return;
        if (root.__journeyCollectorIntegrated) return;
        if (root.SycmProductChatExporter) {
            const notify = () => {
                if (root.document.getElementById('journey-collector-conflict')) return;
                const notice = root.document.createElement('div');
                notice.id = 'journey-collector-conflict';
                notice.setAttribute('role', 'alert');
                notice.textContent = '请先停用旧油猴导出脚本并刷新，以使用插件内采集';
                notice.style.cssText = 'position:fixed;right:24px;top:24px;z-index:2147483647;max-width:440px;padding:16px 20px;background:#fff5ed;border:1px solid #e0b18b;border-radius:10px;color:#8b421a;font:14px/1.6 Arial,Microsoft YaHei,sans-serif;box-shadow:0 4px 20px #0002';
                root.document.body.appendChild(notice);
            };
            if (root.document.body) notify();
            else root.document.addEventListener('DOMContentLoaded', notify, {once: true});
            return;
        }
        root.__journeyCollectorIntegrated = true;
    }
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root && root.document) {
        root.SycmProductChatExporter = api;
        api.bootstrap();
    }
})(typeof window !== 'undefined' ? window : null, function () {
    'use strict';

    const APP_VERSION = '2.1.1-beta.1';
    const PARSER_VERSION = 1;
    const DATA_SCHEMA_VERSION = 1;
    const DB_NAME = 'sycm-product-chat-exporter';
    const DB_VERSION = 3;
    let dbPromise = null;

    // Capture native fetch before installNetworkObserver monkey-patches window.fetch
    // to prevent self-hooking double response.clone().json() and schema traversal.
    const nativeFetch = typeof window !== 'undefined' && typeof window.fetch === 'function'
        ? window.fetch.bind(window)
        : (typeof fetch === 'function' ? fetch : null);

    const LIST_PATH = '/csp/api/item/detail/cst/list.json';
    const DETAIL_PATH = '/csp/api/detail/list';
    const PAGE_ADAPTERS = Object.freeze({
        product: { path: LIST_PATH, source: 'sycm_product_consultation', pageParam: 'page', rowsField: 'data', countField: 'recordCount', filePrefix: 'sycm', defaultPageSize: 100 },
        reception: { path: '/csp/api/ww/consultation/detail/list', source: 'sycm_reception', pageParam: 'pageNo', rowsField: 'dataSource', countField: 'count', filePrefix: 'sycm_reception', defaultPageSize: 200 },
        transaction: { path: '/csp/api/store/sale/detail/list', source: 'sycm_transaction', pageParam: 'pageNo', rowsField: 'dataSource', countField: 'count', filePrefix: 'sycm_transaction', defaultPageSize: 200 },
        lost: { path: '/csp/api/inquiry/loss/list', source: 'sycm_lost_inquiry', pageParam: 'pageNo', rowsField: 'dataSource', countField: 'count', filePrefix: 'sycm_lost', defaultPageSize: 200 },
        quality: { path: '/csp/api/evaluation/detail/list', source: 'sycm_quality_evaluation', pageParam: 'pageNo', rowsField: 'dataSource', countField: 'count', filePrefix: 'sycm_quality', defaultPageSize: 200 },
        after_sale: { path: '/csp/api/refund/all/detail/list', source: 'sycm_after_sale', pageParam: 'pageNo', rowsField: 'dataSource', countField: 'count', filePrefix: 'sycm_after_sale', defaultPageSize: 200 }
    });
    const LIST_PAGE_SIZE_CANDIDATES = Object.freeze([200, 100, 50, 20, 10]);
    const DIAGNOSTIC_LIST_PATHS = Object.freeze(Object.fromEntries(Object.entries(PAGE_ADAPTERS).filter(([key]) => key !== 'product').map(([key, adapter]) => [key, adapter.path])));
    const SUPPORTED_PAGE_KEYS = new Set(Object.keys(PAGE_ADAPTERS));
    const PERFORMANCE_PAGES = Object.freeze([
        { key: 'reception', label: '接待明细', markers: ['接待人数', '接待时间'] },
        { key: 'transaction', label: '成交明细', markers: ['成交金额', '成交订单'] },
        { key: 'lost', label: '流失明细', markers: ['流失原因', '流失金额'] },
        { key: 'quality', label: '质量明细', markers: ['评价类型', '评价结果', '邀评时间'] },
        { key: 'product', label: '商品明细', markers: ['商品咨询明细', '商品推荐明细', '商品销售明细'] },
        { key: 'after_sale', label: '售后明细', markers: ['售后原因', '售后服务'] }
    ]);
    const STATUS_LABELS = Object.freeze({ '8': '待定' });
    const TERMINAL_SESSION_STATUSES = new Set(['success', 'empty']);
    // Reception is the superset of shop chats (95%+ overlap with transaction/lost/quality); run it first for max cache hit rate.
    const QUEUE_PAGE_PRIORITY = Object.freeze(['reception', 'product', 'transaction', 'lost', 'quality', 'after_sale']);
    const detectedListPageSizes = new Map();

    const state = {
        phase: 'idle',
        pauseRequested: false,
        stopRequested: false,
        runningPromise: null,
        currentBatchId: '',
        currentQuery: null,
        currentPage: null,
        modal: null,
        lastError: '',
        observedRequests: [],
        networkObserverInstalled: false,
        queryQueue: [],
        queueRunningPromise: null,
        queueStopRequested: false,
        adaptiveConcurrency: 6,
        exportBusy: false,
        restoring: false,
        restored: false,
        runningQuery: null,
        forceRefresh: false,
        requestControllers: new Set(),
        progress: null,
        fatalError: null,
        legacyCacheChecked: false,
        hasLegacyUnbackfilledSessions: false,
        config: {
            maxRetries: 3,
            retryBaseMs: 1200,
            minDelayMs: 0,
            maxDelayMs: 0,
            minDispatchGapMs: 45,
            listConcurrency: 4,
            detailPageConcurrency: 3,
            maxPages: 10000,
            initialConcurrency: 6,
            maxConcurrency: 8,
            aimdGrowEvery: 25,
            idbFlushBatchSize: 30,
            idbFlushIntervalMs: 1500
        }
    };

    class ExporterError extends Error {
        constructor(code, message, options) {
            super(message);
            this.name = 'ExporterError';
            this.code = code;
            this.pause = Boolean(options?.pause);
            this.details = options?.details || null;
        }
    }

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const cleanText = value => String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    const unique = values => Array.from(new Set((values || []).filter(Boolean)));
    const compareAsc = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

    // Zero-clamping macrotask yield using MessageChannel (avoids Chrome 4ms/1000ms setTimeout clamping).
    const yieldToMain = (() => {
        if (typeof MessageChannel !== 'undefined') {
            return () => new Promise(resolve => {
                const channel = new MessageChannel();
                channel.port1.onmessage = () => {
                    channel.port1.close();
                    channel.port2.close();
                    resolve();
                };
                channel.port2.postMessage(null);
            });
        }
        return () => new Promise(resolve => setTimeout(resolve, 0));
    })();

    function stableHash(value) {
        let hash = 0xcbf29ce484222325n;
        const text = String(value == null ? '' : value);
        for (let index = 0; index < text.length; index += 1) {
            hash ^= BigInt(text.charCodeAt(index));
            hash = BigInt.asUintN(64, hash * 0x100000001b3n);
        }
        return hash.toString(16).padStart(16, '0');
    }

    function csvEscape(value) {
        let text = value == null ? '' : String(value);
        if (/^[\s]*[=+@-]/.test(text) || /^\d{16,}$/.test(text)) text = `'${text}`;
        return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    }

    function normalizeDate(value) {
        const text = cleanText(value);
        const compact = text.match(/^(20\d{2})(\d{2})(\d{2})$/);
        if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
        const match = text.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
        if (!match) return '';
        return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}`;
    }

    function normalizeTimestamp(value) {
        const text = cleanText(value);
        const match = text.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})[日\sT]+(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?/);
        if (!match) return '';
        const milliseconds = match[7] ? `.${match[7].padEnd(3, '0')}` : '';
        return `${match[1]}-${match[2].padStart(2, '0')}-${match[3].padStart(2, '0')}T${match[4].padStart(2, '0')}:${match[5]}:${match[6]}${milliseconds}+08:00`;
    }

    function safeFilePart(value) {
        return cleanText(value).replace(/[\\/:*?"<>|]/g, '_').slice(0, 100) || 'unknown';
    }

    function isSilentAccount(row) {
        const accountId = cleanText(row?.accountId);
        const accountNick = cleanText(row?.accountNick);
        return accountId === '-1' || accountNick === '静默';
    }

    function buildDataId(row) {
        const parts = [row?.cstStatDate, row?.sellerId, row?.accountId, row?.byrId].map(cleanText);
        if (parts.some(part => !part)) throw new ExporterError('invalid_consultation', '商品咨询记录缺少构造聊天键所需字段');
        return parts.join('_');
    }

    function buildLostDataId(row) {
        if (isSilentAccount(row)) throw new ExporterError('silent_order', '静默下单无客服聊天记录');
        const parts = [row?.dateId || row?.ds, row?.sellerId, row?.accountId, row?.buyerId].map(cleanText);
        if (parts.some(part => !part)) throw new ExporterError('invalid_lost_record', '流失记录缺少构造聊天键所需字段');
        return parts.join('_');
    }

    function buildChatKey(dataId) {
        return `sycm_chat_${stableHash(dataId)}`;
    }

    function buildConsultationId(row, dataId) {
        const fingerprint = [
            dataId,
            row?.itemId || row?.item?.itemId,
            row?.startTimeStr,
            row?.endTimeStr,
            row?.cstStatus
        ].map(cleanText).join('\u001f');
        return `sycm_consult_${stableHash(fingerprint)}`;
    }

    function extractUrls(text) {
        return unique(String(text || '').match(/https?:\/\/[^\s<>"']+/gi) || []);
    }

    function extractProductId(textOrUrls) {
        const text = Array.isArray(textOrUrls) ? textOrUrls.join(' ') : String(textOrUrls || '');
        const match = text.match(/[?&](?:id|itemId)=(\d{5,})/i);
        return match ? match[1] : '';
    }

    function inferMessageType(text, urls) {
        const value = cleanText(text);
        const allUrls = urls || extractUrls(value);
        if (/系统提醒|当前用户来自|欢迎您光临本店/.test(value)) return 'system';
        if (extractProductId(allUrls)) return 'product';
        if (/\.(?:png|jpe?g|gif|webp)(?:\?|$)/i.test(allUrls.join(' ')) || /img\.alicdn\.com/i.test(allUrls.join(' '))) return 'image';
        if (/订单|trade|order/i.test(value)) return 'order';
        if (value) return 'text';
        return 'unknown';
    }

    function statusLabel(code) {
        return STATUS_LABELS[String(code == null ? '' : code)] || '';
    }

    function normalizeConsultation(row, batchId) {
        if (!row || typeof row !== 'object') throw new ExporterError('invalid_consultation', '商品咨询记录不是对象');
        const dataId = buildDataId(row);
        const chatKey = buildChatKey(dataId);
        const item = row.item || {};
        const buyerIdHash = `buyer_${stableHash(row.byrId)}`;
        const id = buildConsultationId(row, dataId);
        return {
            id: `${batchId}|${id}`,
            consultation_id: id,
            batch_id: batchId,
            source: 'sycm_product_consultation',
            data_id: dataId,
            chat_key: chatKey,
            consultation_date: normalizeDate(row.cstStatDate),
            product_id: cleanText(row.itemId || item.itemId),
            product_title: cleanText(item.title),
            product_url: cleanText(item.detailUrl).replace(/^\/\//, 'https://'),
            product_image_url: cleanText(item.pictUrl).replace(/^\/\//, 'https://'),
            buyer_masked: cleanText(row.byrNick),
            buyer_raw: '',
            buyer_anonymous: buyerIdHash,
            buyer_source_id: cleanText(row.byrId),
            seller_id: cleanText(row.sellerId),
            staff_account_id: cleanText(row.accountId),
            staff_account_name: cleanText(row.accountNick),
            staff_display_name: cleanText(row.psnNickName),
            consultation_status_code: cleanText(row.cstStatus),
            consultation_status_label: statusLabel(row.cstStatus),
            start_time: normalizeTimestamp(row.startTimeStr),
            end_time: normalizeTimestamp(row.endTimeStr),
            capture_status: 'pending',
            failure_reason: '',
            captured_at: ''
        };
    }

    function normalizeLostRecord(row, batchId) {
        return normalizePerformanceRecord(row, batchId, 'lost');
    }

    function normalizePerformanceRecord(row, batchId, pageKey) {
        const adapter = PAGE_ADAPTERS[pageKey];
        if (!adapter || pageKey === 'product' || !row || typeof row !== 'object') throw new ExporterError('invalid_performance_record', '绩效明细记录或页面类型无效');
        const silent = isSilentAccount(row);
        let dataId = '';
        if (!silent) {
            try {
                dataId = buildLostDataId(row);
            } catch (_) { /* records without a complete chat key remain exportable */ }
        }
        const chatKey = dataId ? buildChatKey(dataId) : '';
        const sourceRecordId = cleanText(row.id || row.orderId || row.caseId || row.mordId);
        const startTime = row.startTime || row.createTime || row.servTime || row.caseCreateTime || row.ordPayTime || '';
        const endTime = row.endTime || row.payTime || row.sendTime || row.caseEndTime || startTime;
        // Include raw silent identity in fingerprint so silent orders without dataId never collide on recordId
        const fingerprintKey = dataId || (silent ? [row.dateId || row.ds, row.sellerId, row.accountId, row.buyerId].map(cleanText).join('_') : '');
        const fingerprint = [pageKey, fingerprintKey, sourceRecordId, row.itemId, startTime, endTime].map(cleanText).join('\u001f');
        const recordId = `sycm_${pageKey}_${stableHash(fingerprint)}`;
        const recordType = { reception: 'reception', transaction: 'transaction', lost: 'lost_inquiry', quality: 'quality_evaluation', after_sale: 'after_sale' }[pageKey];
        const statusCode = {
            reception: cleanText(row.isUnReply || 'reception'),
            transaction: cleanText(row.payStatus || 'transaction'),
            lost: 'lost',
            quality: cleanText(row.lstEvaScore || row.source || 'evaluation'),
            after_sale: cleanText(row.caseStatusId || row.caseStatus || 'after_sale')
        }[pageKey];
        const statusLabelValue = {
            reception: cleanText(row.isUnReply || '接待记录'),
            transaction: cleanText(row.payStatus || '成交记录'),
            lost: '询单流失',
            quality: '接待评价',
            after_sale: cleanText(row.caseStatus || '售后记录')
        }[pageKey];
        return {
            id: `${batchId}|${recordId}`,
            consultation_id: recordId,
            batch_id: batchId,
            source: adapter.source,
            record_type: recordType,
            source_record_id: sourceRecordId,
            data_id: dataId,
            chat_key: chatKey,
            consultation_date: normalizeDate(row.dateId || row.ds),
            product_id: cleanText(row.itemId),
            product_title: cleanText(row.itemTitle),
            product_url: '',
            product_image_url: '',
            buyer_masked: cleanText(row.buyerNick),
            buyer_raw: '',
            buyer_anonymous: row.buyerId ? `buyer_${stableHash(row.buyerId)}` : '',
            buyer_source_id: cleanText(row.buyerId),
            seller_id: cleanText(row.sellerId),
            staff_account_id: cleanText(row.accountId),
            staff_account_name: cleanText(row.accountNick),
            staff_display_name: cleanText(row.psnNickName),
            consultation_status_code: statusCode,
            consultation_status_label: statusLabelValue,
            start_time: normalizeTimestamp(startTime),
            end_time: normalizeTimestamp(endTime),
            reception_seller_first: cleanText(row.isSellerFst),
            reception_unreplied: cleanText(row.isUnReply),
            order_id: cleanText(row.orderId),
            parent_order_id: cleanText(row.mordId),
            order_created_time: normalizeTimestamp(row.createTime),
            order_pay_time: normalizeTimestamp(row.payTime || row.ordPayTime),
            order_created_amount: row.createAmt == null ? '' : row.createAmt,
            order_paid_amount: row.ordPayAmt == null ? '' : row.ordPayAmt,
            pay_status: cleanText(row.payStatus),
            evaluation_source: cleanText(row.source),
            evaluation_score: cleanText(row.lstEvaScore),
            service_time: normalizeTimestamp(row.servTime),
            evaluation_send_time: normalizeTimestamp(row.sendTime),
            after_sale_case_id: cleanText(row.caseId),
            after_sale_scene: cleanText(row.caseSceneType),
            after_sale_status: cleanText(row.caseStatus),
            after_sale_reason_id: cleanText(row.fstReasonId),
            after_sale_reason: cleanText(row.fstReasonName),
            refund_claim_amount: row.refundClaimAmt == null ? '' : row.refundClaimAmt,
            refund_real_amount: row.refundRealAmt == null ? '' : row.refundRealAmt,
            seller_responsible: cleanText(row.isSlrRes),
            refund_timeout: cleanText(row.isTimeoutRfd),
            judgment_timeout: cleanText(row.isTimeoutJudge),
            refund_processor: cleanText(row.refundProcessor),
            action_list: cleanText(row.actionList),
            capture_status: chatKey ? 'pending' : (silent ? 'silent_no_chat' : 'no_chat_key'),
            failure_reason: chatKey ? '' : (silent ? '静默下单无客服聊天' : '平台未提供完整聊天关联字段'),
            captured_at: ''
        };
    }

    function isSellerName(name, context) {
        const sender = cleanText(name);
        const sellerNames = unique([
            context.sellerNick,
            context.accountNick,
            context.staffDisplayName,
            context.sellerDisplayName
        ].map(cleanText));
        return sellerNames.some(value => sender === value || sender.startsWith(`${value}:`) || value.startsWith(`${sender}:`));
    }

    function inferBuyerRaw(rows, context) {
        for (const row of rows || []) {
            for (const name of [row.userNickFrom, row.userNickTo]) {
                const cleaned = cleanText(name);
                if (cleaned && !isSellerName(cleaned, context)) return cleaned;
            }
        }
        return '';
    }

    function normalizeMessage(row, context) {
        if (!row || typeof row !== 'object') throw new ExporterError('invalid_message', '聊天消息不是对象');
        const sourceMessageId = cleanText(row.msgId);
        if (!sourceMessageId) throw new ExporterError('invalid_message', '聊天消息缺少 msgId');
        const text = cleanText(row.msg);
        const urls = extractUrls(text);
        const senderDisplay = cleanText(row.userNickFrom || row.accountNick);
        const senderRole = isSellerName(senderDisplay, context) ? 'seller' : 'buyer';
        const globalMessageId = `gmsg_${stableHash(`sycm\u001f${sourceMessageId}`)}`;
        const timestamp = normalizeTimestamp(row.gmtCreated);
        const messageDate = normalizeDate(row.dateId || row.gmtCreated);
        return {
            id: buildBatchMessageId(context.batchId, context.chatKey, globalMessageId),
            source: 'sycm',
            schema_version: DATA_SCHEMA_VERSION,
            batch_id: context.batchId,
            source_message_id: sourceMessageId,
            global_message_id: globalMessageId,
            data_id: context.dataId,
            chat_key: context.chatKey,
            conversation_id: context.chatKey,
            thread_id: context.chatKey,
            staff: context.staffDisplayName || context.accountNick,
            query_date: context.queryStartDate === context.queryEndDate ? context.queryStartDate : '',
            query_start_date: context.queryStartDate,
            query_end_date: context.queryEndDate,
            consultation_date: messageDate,
            timestamp,
            timestamp_raw: cleanText(row.gmtCreated),
            date: messageDate,
            time: timestamp ? timestamp.slice(11, 19) : '',
            sender_role: senderRole,
            sender_display: senderDisplay,
            receiver_display: cleanText(row.userNickTo),
            buyer_raw: context.buyerRaw,
            buyer_masked: context.buyerMasked,
            buyer_anonymous: context.buyerAnonymous,
            staff_account_id: cleanText(row.accountId || context.accountId),
            staff_account_name: cleanText(row.accountNick || context.accountNick),
            staff_display_name: context.staffDisplayName,
            seller_id: cleanText(row.sellerId || context.sellerId),
            message_type: inferMessageType(text, urls),
            text,
            urls,
            image_urls: urls.filter(url => /img\.alicdn\.com|\.(?:png|jpe?g|gif|webp)(?:\?|$)/i.test(url)),
            product_id: extractProductId(urls),
            order_id: '',
            capture_status: 'captured'
        };
    }

    function buildBatchMessageId(batchId, chatKey, globalMessageId) {
        return `${batchId}|${chatKey}|${globalMessageId}`;
    }

    // Supports concurrent page fetching for pages 2..N once page 1 reveals expectedCount and pageSize.
    async function collectPaginatedRows(fetchPage, options = {}) {
        const maxPages = options.maxPages || 10000;
        const getRows = options.getRows || (payload => payload.rows);
        const getCount = options.getCount || (payload => payload.count);
        const concurrency = Math.max(1, Number(options.concurrency) || 1);
        let expectedCount;

        function readPage(payload) {
            const rows = getRows(payload);
            const count = Number(getCount(payload));
            if (!Array.isArray(rows) || !Number.isFinite(count) || count < 0) {
                throw new ExporterError('schema_changed', '分页接口返回结构不符合预期', { pause: true });
            }
            if (expectedCount !== undefined && count !== expectedCount) {
                throw new ExporterError('count_changed', `运行期间记录总数从 ${expectedCount} 变为 ${count}`, { pause: true });
            }
            return { rows, count };
        }

        const first = readPage(await fetchPage(1));
        expectedCount = first.count;
        if (first.rows.length >= expectedCount) {
            if (first.rows.length !== expectedCount) {
                throw new ExporterError('count_mismatch', `接口声明 ${expectedCount} 条，实际取得 ${first.rows.length} 条`, { pause: true });
            }
            return { rows: first.rows, expectedCount };
        }
        const rows = [];
        const fingerprints = new Set();

        function appendPage(page, pageRows) {
            if (!pageRows.length && rows.length < expectedCount) {
                throw new ExporterError('premature_empty_page', `第 ${page} 页为空，但仅取得 ${rows.length}/${expectedCount} 条`, { pause: true });
            }
            if (!pageRows.length) return;
            const fingerprint = stableHash(JSON.stringify(pageRows));
            if (fingerprints.has(fingerprint)) {
                throw new ExporterError('repeated_page', `第 ${page} 页与先前页面重复`, { pause: true });
            }
            fingerprints.add(fingerprint);
            // Avoid spread argument limits for exceptionally large API pages.
            for (const row of pageRows) rows.push(row);
        }

        appendPage(1, first.rows);
        const estimatedPages = first.rows.length ? Math.min(maxPages, Math.ceil(expectedCount / first.rows.length)) : 1;
        let nextPage = 2;
        if (rows.length < expectedCount && concurrency > 1 && estimatedPages > 1) {
            const pages = new Map();
            let cursor = 2;
            let failure;
            const worker = async () => {
                try {
                    while (!failure && cursor <= estimatedPages) {
                        const page = cursor++;
                        pages.set(page, readPage(await fetchPage(page)).rows);
                    }
                } catch (error) { failure = failure || error; }
            };
            // Settle in-flight work before propagating an error; no detached fetches.
            await Promise.all(Array.from({ length: Math.min(concurrency, estimatedPages - 1) }, worker));
            if (failure) throw failure;
            for (let page = 2; page <= estimatedPages; page += 1) appendPage(page, pages.get(page) || []);
            nextPage = estimatedPages + 1;
        }
        for (let page = nextPage; page <= maxPages && rows.length < expectedCount; page += 1) {
            appendPage(page, readPage(await fetchPage(page)).rows);
        }
        if (rows.length !== expectedCount) {
            throw new ExporterError('count_mismatch', `接口声明 ${expectedCount} 条，实际取得 ${rows.length} 条`, { pause: true });
        }
        return { rows, expectedCount };
    }

    function canonicalRow(value) {
        if (Array.isArray(value)) return `[${value.map(canonicalRow).join(',')}]`;
        if (value && typeof value === 'object') return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalRow(value[key])}`).join(',')}}`;
        return JSON.stringify(value);
    }

    // Lazy canonicalRow: only compute deep canonical fingerprint when an ID actually collides (>1 occurrence).
    function auditProductPages(pages, batchId, normalizeRow = normalizeConsultation) {
        const groups = new Map();
        pages.forEach((rows, pageIndex) => rows.forEach((raw, rowIndex) => {
            const row = normalizeRow(raw, batchId);
            let list = groups.get(row.id);
            if (!list) {
                list = [];
                groups.set(row.id, list);
            }
            list.push({ row, raw, page: pageIndex + 1, row_index: rowIndex + 1 });
        }));
        const conflicts = [];
        const rows = [];
        for (const entries of groups.values()) {
            if (entries.length === 1) {
                rows.push({ ...entries[0].row, list_record_status: 'unique', list_occurrence_count: 1 });
                continue;
            }
            const withFp = entries.map(entry => ({ ...entry, fingerprint: canonicalRow(entry.raw) }));
            const kind = new Set(withFp.map(entry => entry.fingerprint)).size === 1 ? 'duplicate_unverified' : 'identity_conflict';
            rows.push({ ...withFp[0].row, list_record_status: kind, list_occurrence_count: withFp.length });
            const fields = unique(withFp.flatMap(entry => Object.keys(entry.raw)));
            conflicts.push({
                consultation_id: withFp[0].row.consultation_id,
                kind,
                differing_fields: fields.filter(key => new Set(withFp.map(entry => canonicalRow(entry.raw[key]))).size > 1),
                occurrences: withFp.map(entry => ({ page: entry.page, row_index: entry.row_index, row_hash: stableHash(entry.fingerprint) }))
            });
        }
        return { rows, audit: {
            raw_record_count: pages.reduce((sum, page) => sum + page.length, 0),
            unique_record_count: rows.length,
            duplicate_extra_count: conflicts.reduce((sum, conflict) => sum + conflict.occurrences.length - 1, 0),
            unresolved_groups: conflicts.length,
            conflicts
        } };
    }

    // Checkpoints contain source rows only, never query URLs or request tokens.
    // Supports concurrent page fetching + batched checkpoint persistence.
    async function collectProductPages(fetchPage, options = {}) {
        const checkpoint = options.checkpoint?.version === 1 ? options.checkpoint : { version: 1, pages: [], expectedCount: null };
        const listConcurrency = Math.max(1, Number(options.concurrency) || 1);
        const checkpointEvery = Math.max(1, Number(options.checkpointEvery) || 5);
        const save = async () => { if (options.onCheckpoint) await options.onCheckpoint(checkpoint); };
        const checked = async page => {
            const result = await fetchPage(page);
            if (!Array.isArray(result?.rows) || !Number.isInteger(Number(result.count)) || Number(result.count) < 0) {
                throw new ExporterError('schema_changed', '商品明细分页字段异常', { pause: true });
            }
            return { rows: result.rows, count: Number(result.count) };
        };
        const first = await checked(1);
        if (checkpoint.invalidated) checkpoint.pages = [];
        checkpoint.invalidated = false;
        if (checkpoint.pages.length && (checkpoint.expectedCount !== first.count || checkpoint.pages[0].length !== first.rows.length || canonicalRow(checkpoint.pages[0]) !== canonicalRow(first.rows))) {
            checkpoint.pages = [];
        }
        if (checkpoint.pages.length > 1) {
            const tail = await checked(checkpoint.pages.length);
            if (tail.count !== first.count || canonicalRow(tail.rows) !== canonicalRow(checkpoint.pages.at(-1))) checkpoint.pages = [];
        }
        checkpoint.expectedCount = first.count;
        checkpoint.pages[0] = first.rows;
        checkpoint.audit = null;
        await save();
        const readPage = async page => {
            const result = await checked(page);
            if (result.count !== checkpoint.expectedCount) {
                checkpoint.invalidated = true;
                await save();
                throw new ExporterError('count_changed', '运行期间商品记录总数变化，请重新续传', { pause: true });
            }
            if (!result.rows.length && result.count) throw new ExporterError('premature_empty_page', `第 ${page} 页为空`, { pause: true });
            return result.rows;
        };
        let count = checkpoint.pages.reduce((sum, page) => sum + page.length, 0);
        if (!first.rows.length && first.count) throw new ExporterError('premature_empty_page', '第 1 页为空', { pause: true });

        if (count < checkpoint.expectedCount) {
            const maxPages = options.maxPages || 10000;
            const pageSize = first.rows.length;
            const totalPages = Math.min(maxPages, Math.ceil(checkpoint.expectedCount / pageSize));
            const startPage = checkpoint.pages.length + 1;

            if (listConcurrency > 1 && totalPages >= startPage) {
                const pagesToFetch = [];
                for (let p = startPage; p <= totalPages; p += 1) pagesToFetch.push(p);
                let cursor = 0;
                let completedSinceSave = 0;
                let saveChain = Promise.resolve();
                const worker = async () => {
                    while (cursor < pagesToFetch.length) {
                        const pageNum = pagesToFetch[cursor++];
                        const rows = await readPage(pageNum);
                        checkpoint.pages[pageNum - 1] = rows;
                        completedSinceSave += 1;
                        if (completedSinceSave >= checkpointEvery) {
                            completedSinceSave = 0;
                            saveChain = saveChain.then(() => save());
                            await saveChain;
                        }
                    }
                };
                await Promise.all(Array.from({ length: Math.min(listConcurrency, pagesToFetch.length) }, () => worker()));
                await saveChain;
                count = checkpoint.pages.reduce((sum, page) => sum + (page ? page.length : 0), 0);
                await save();
            }

            // Fallback sequential loop if server returned variable page sizes
            while (count < checkpoint.expectedCount && checkpoint.pages.length < maxPages) {
                const rows = await readPage(checkpoint.pages.length + 1);
                checkpoint.pages.push(rows);
                count += rows.length;
                if (checkpoint.pages.length % checkpointEvery === 0 || count >= checkpoint.expectedCount) {
                    await save();
                }
            }
        }

        if (count !== checkpoint.expectedCount) throw new ExporterError('count_mismatch', `接口声明 ${checkpoint.expectedCount} 条，实际取得 ${count} 条`, { pause: true });
        let result = auditProductPages(checkpoint.pages, options.batchId, options.normalizeRow);
        const initialConflicts = result.audit.conflicts;
        checkpoint.audit = result.audit;
        await save();
        let rounds = 0;
        // Two bounded passes: replace pages, never union overlapping snapshots.
        while (result.audit.unresolved_groups && rounds < 2) {
            const affected = new Set();
            for (const conflict of result.audit.conflicts) for (const occurrence of conflict.occurrences) {
                for (const page of [occurrence.page - 1, occurrence.page, occurrence.page + 1]) {
                    if (page > 0 && page <= checkpoint.pages.length) affected.add(page);
                }
            }
            const retryPages = Array.from(affected).sort((a, b) => a - b).slice(0, 20);
            rounds += 1;
            for (const page of retryPages) {
                options.onRecheck?.(page, rounds);
                const rows = await readPage(page);
                if (rows.length !== checkpoint.pages[page - 1].length) {
                    checkpoint.invalidated = true;
                    await save();
                    throw new ExporterError('page_size_changed', `复查第 ${page} 页记录数变化，请续传重查`, { pause: true });
                }
                checkpoint.pages[page - 1] = rows;
            }
            await save();
            result = auditProductPages(checkpoint.pages, options.batchId, options.normalizeRow);
            checkpoint.audit = result.audit;
            await save();
        }
        result.audit.recheck_rounds = rounds;
        result.audit.initial_conflicts = initialConflicts;
        checkpoint.audit = result.audit;
        await save();
        return { rows: checkpoint.pages.flat(), normalizedRows: result.rows, expectedCount: checkpoint.expectedCount, audit: result.audit };
    }

    function summarizeCompleteness(batch, consultations, sessions, messages) {
        const uniqueChats = new Set(consultations.map(row => row.chat_key).filter(Boolean));
        const noChatKeyCount = consultations.filter(row => !row.chat_key).length;
        const sessionByChat = new Map(sessions.map(session => [session.chat_key, session]));
        const success = sessions.filter(session => session.status === 'success').length;
        const empty = sessions.filter(session => session.status === 'empty').length;
        const failed = sessions.filter(session => session.status === 'failed').length;
        const unprocessed = Array.from(uniqueChats).filter(chatKey => !['success', 'empty', 'failed'].includes(sessionByChat.get(chatKey)?.status)).length;
        const messageCounts = new Map();
        for (const message of messages) messageCounts.set(message.chat_key, (messageCounts.get(message.chat_key) || 0) + 1);
        const messageMismatchCount = sessions.filter(session => TERMINAL_SESSION_STATUSES.has(session.status) && (
            (messageCounts.get(session.chat_key) || 0) !== session.message_count
            || !Number.isInteger(session.source_message_count)
            || session.source_message_count !== session.message_count
            || (session.status === 'empty' && session.message_count !== 0)
        )).length;
        const messageCountMatches = messageMismatchCount === 0;
        const platformCount = Number(batch?.platform_record_count || 0);
        const consultationsMatch = platformCount === consultations.length;
        const listIntegrityOk = !batch?.list_audit?.unresolved_groups;
        const sessionsAccounted = uniqueChats.size === success + empty + failed && unprocessed === 0;
        const orphanMessages = messages.filter(message => !uniqueChats.has(message.chat_key)).length;
        return {
            platform_record_count: platformCount,
            saved_consultation_count: consultations.length,
            unique_chat_count: uniqueChats.size,
            no_chat_key_count: noChatKeyCount,
            success_count: success,
            empty_count: empty,
            failed_count: failed,
            unprocessed_count: unprocessed,
            saved_message_count: messages.length,
            message_mismatch_count: messageMismatchCount,
            orphan_message_count: orphanMessages,
            consultations_match: consultationsMatch,
            list_integrity_ok: listIntegrityOk,
            list_conflict_count: Number(batch?.list_audit?.unresolved_groups || 0),
            sessions_accounted: sessionsAccounted,
            message_count_matches: messageCountMatches,
            complete: consultationsMatch && listIntegrityOk && sessionsAccounted && messageCountMatches && failed === 0 && orphanMessages === 0 && batch?.shop_verified !== false
        };
    }

    const spaceHelp = '本机可用空间不足，采集已暂停。请先给 Chrome 配置所在磁盘腾出空间，或在「存储管理」备份并清理旧记录。保留本站数据，回到原日期继续运行队列。';
    function storageProblem(err) {
        if (/FILE_ERROR_NO_SPACE|disk full|no space left|quotaexceeded|quota exceeded|storage quota|空间不足/i.test([err?.name,err?.message,err?.cause?.message].join(' ')))
            return new ExporterError('storage_full',spaceHelp,{pause:true});
        if (/connection is closing|database connection is closed|database is closing/i.test(err?.message||''))
            return new ExporterError('storage_closed','本机数据库已断开，请检查磁盘空间，刷新页面后回到原日期继续。不要清除本站数据。',{pause:true});
        return err;
    }
    const mib=1048576;
    const sizeLabel=b=>b>=1024*mib?(b/(1024*mib)).toFixed(2)+' GiB':(b/mib).toFixed(1)+' MiB';
    let checkTime=0, probe;
    async function inspectSpace(enforce=false) {
        let stat;
        try {stat=await navigator.storage?.estimate?.();} catch (_) {}
        const valid=Number.isFinite(stat?.usage)&&stat?.quota>0;
        const left=valid?Math.max(0,stat.quota-stat.usage):Infinity;
        const el=ui('[data-space]');
        if(el)el.textContent=valid?'本站已用约 '+sizeLabel(stat.usage)+' · 配额剩余约 '+sizeLabel(left)+'。包含本站其他数据，实际磁盘余量请在系统查看。':'浏览器未提供用量，请在系统查看磁盘剩余空间。';
        if(enforce&&left<512*mib)setStatus('本站配额剩余不足 512 MiB，建议分段采集并备份。',true);
        const summary=ui('.journey-storage summary');
        if(summary)summary.textContent='存储管理 · '+(left<512*mib?'剩余配额偏低，请检查空间':'备份与清理历史');
        if(enforce&&left<64*mib)throw storageProblem(Error('空间不足'));
    }
    async function guardSpace(force=false){
        if(!force&&state.fatalError?.code==='storage_full')throw state.fatalError;
        if(probe)return probe;
        if(!force&&Date.now()-checkTime<3000)return;
        checkTime=Date.now();
        probe=inspectSpace(true).catch(error=>{
            if(state.runningPromise){
                state.fatalError=error;
                for(const controller of state.requestControllers)controller.abort();
            }
            throw error;
        }).finally(()=>{probe=null;});
        return probe;
    }
    const protectedBatch=id=>state.queryQueue.some(q=>q.batchId===id)||state.currentBatchId===id||state.runningQuery?.batchId===id;
    let cleanupRows=[],spaceEpoch=0;
    function cleanupSelection(){
        return cleanupRows[Number(ui('[data-old]')?.value)] || null;
    }
    async function refreshStorage(){
        const select=ui('[data-old]'),epoch=++spaceEpoch;
        if(!select)return;
        await inspectSpace();
        const rows=await dbAll('batches');
        if(epoch!==spaceEpoch||select!==ui('[data-old]'))return;
        const sets=new Map();
        for(const b of rows){
            if(!PAGE_ADAPTERS[b.page_key]||!b.shop_id||!b.shop_verified||b.status!=='complete'||protectedBatch(b.id))continue;
            const label=b.shop_id+' · '+b.query_start_date+' ~ '+b.query_end_date;
            if(!sets.has(label))sets.set(label,{label,items:[]});
            sets.get(label).items.push(b);
        }
        // A workbench ZIP accepts at most one task per category. Separate repeated filters.
        cleanupRows=Array.from(sets.values()).flatMap(group=>{
            if(new Set(group.items.map(b=>b.page_key)).size===group.items.length)return [group];
            return group.items.map(b=>({label:group.label+' · '+pageName({pageKey:b.page_key})+' · '+new Date(b.updated_at).toLocaleString('zh-CN'),items:[b]}));
        }).sort((a,b)=>a.label.localeCompare(b.label));
        select.replaceChildren(new Option(cleanupRows.length?'请选择已完成的历史任务':'没有可清理的已完成任务','-1'));
        cleanupRows.forEach(({label,items},i)=>select.add(new Option(label+' · '+items.length+' 项 · '+items.reduce((n,b)=>n+Number(b.platform_record_count||0),0)+' 条',String(i))));
        renderControls();
    }
    async function removeCompleted(group){
        const db=await openDb();
        const ids=new Set(group.items.map(b=>b.id));
        if(!ids.size||[...ids].some(protectedBatch))throw Error('当前任务受保护，请刷新列表。');
        const prune=lists=>lists.map(list=>list.filter(q=>!ids.has(q.batchId))).filter(list=>list.length);
        await new Promise((resolve,reject)=>{
            const scoped=['sessions','messages','consultations','list_pages'];
            const tx=db.transaction(['settings','batches','chat_cache',...scoped],'readwrite');
            let reason='';
            function cancel(){reason='任务已变化，未清理。请刷新页面再试。';tx.abort();}
            tx.onabort=()=>reject(reason?Error(reason):tx.error||Error('未能完成清理。'));
            tx.oncomplete=resolve;
            const store=tx.objectStore('settings'),q=store.get('queue');
            q.onsuccess=()=>{
                const record=q.result||{id:'queue',queries:[],ranges:[]};
                if((record.version||0)!==revision||record.queries.some(v=>ids.has(v.batchId)))return cancel();
                store.put({...record,version:revision+1,ranges:prune(record.ranges||[])});
                const batches=tx.objectStore('batches'),cache=tx.objectStore('chat_cache');
                for(const row of group.items){
                    const check=batches.get(row.id);
                    check.onsuccess=()=>{
                        const b=check.result;
                        if(!b||b.status!=='complete'||b.shop_id!==row.shop_id||b.updated_at!==row.updated_at)return cancel();
                        batches.delete(row.id);
                        for(const name of scoped){
                            const source=tx.objectStore(name),index=source.index('batch_id');
                            const cursor=name==='sessions'?index.openCursor(row.id):index.openKeyCursor(row.id);
                            cursor.onsuccess=()=>{
                                const c=cursor.result;if(!c)return;
                                if(name==='sessions'&&c.value.chat_key){
                                    const key=c.value.chat_key,r=cache.get(key);
                                    r.onsuccess=()=>{if(ids.has(r.result?.source_batch_id))cache.delete(key);};
                                }
                                source.delete(c.primaryKey);c.continue();
                            };
                        }
                    };
                }
            };
        });
        revision++;
        const remaining=prune([...groups.values()]);
        groups.clear();
        for(const list of remaining)groups.set(rangeKey(list[0]),list);
    }
    async function cleanStorage(cacheOnly){
        if(isBusy())return;
        const group=cleanupSelection();
        if(!cacheOnly&&!group)throw Error('请先选择历史任务。');
        const question=cacheOnly?'仅清除本站所有店铺的共享聊天缓存？已保存任务、聊天和工作台不受影响。下次跨任务可能需要重新读取。':
            '确认已保存并检查 ZIP 备份？将永久删除采集历史 '+group.label+' 的 '+group.items.length+' 项（'+group.items.map(b=>pageName({pageKey:b.page_key})).join('、')+'），包括对应的消息和旧队列记录。工作台副本保留。';
        if(!window.confirm(question))return;
        changing=true;renderControls();
        try{
            await exclusiveTask(async()=>{
                if(!cacheOnly)return removeCompleted(group);
                const db=await openDb();
                await new Promise((resolve,reject)=>{
                    const tx=db.transaction('chat_cache','readwrite');
                    tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||Error('缓存清理失败'));
                    tx.objectStore('chat_cache').clear();
                });
            });
        }finally{changing=false;renderQueue();renderControls();}
        ui('[data-space-note]').textContent=cacheOnly?'已清共享缓存。':'已删除所选采集历史。';
        await refreshStorage();await refreshHistory();
    }

    function openDb() {
        if (typeof indexedDB === 'undefined') return Promise.reject(new ExporterError('indexeddb_unavailable', '当前浏览器不支持 IndexedDB'));
        if (dbPromise) return dbPromise;
        dbPromise = new Promise((resolve, reject) => {
            const request = indexedDB.open(DB_NAME, DB_VERSION);
            let blocked = false;
            request.onupgradeneeded = () => {
                const db = request.result;
                const transaction = request.transaction;
                for (const storeName of ['batches', 'consultations', 'sessions', 'messages']) {
                    const store = db.objectStoreNames.contains(storeName)
                        ? transaction.objectStore(storeName)
                        : db.createObjectStore(storeName, { keyPath: 'id' });
                    if (storeName !== 'batches' && !store.indexNames.contains('batch_id')) store.createIndex('batch_id', 'batch_id', { unique: false });
                    if (storeName === 'consultations' || storeName === 'sessions' || storeName === 'messages') {
                        if (!store.indexNames.contains('chat_key')) store.createIndex('chat_key', 'chat_key', { unique: false });
                    }
                }
                if (!db.objectStoreNames.contains('chat_cache')) db.createObjectStore('chat_cache', { keyPath: 'chat_key' });
                if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'id' });
                if (!db.objectStoreNames.contains('list_pages')) {
                    const store = db.createObjectStore('list_pages', { keyPath: 'id' });
                    store.createIndex('batch_id', 'batch_id', { unique: false });
                }
            };
            request.onblocked = () => { blocked = true; reject(new ExporterError('db_blocked', '数据库升级等待旧标签页关闭；请先关闭其他旧版插件页面', { pause: true })); };
            request.onsuccess = () => {
                const db = request.result;
                if (blocked) { db.close(); return; }
                db.onversionchange = () => { db.close(); dbPromise = null; };
                db.onclose = () => { dbPromise = null; };
                resolve(db);
            };
            request.onerror = () => reject(request.error);
        }).catch(error => { dbPromise = null; throw error; });
        return dbPromise;
    }

    async function dbWrite(puts, deletes = {}) {
        const storeNames = unique([
            ...Object.entries(puts || {}).filter(([, rows]) => rows && rows.length).map(([name]) => name),
            ...Object.entries(deletes || {}).filter(([, keys]) => keys && keys.length).map(([name]) => name)
        ]);
        if (!storeNames.length) return;
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(storeNames, 'readwrite');
            transaction.oncomplete = () => resolve();
            transaction.onabort = () => reject(storageProblem(transaction.error)||new ExporterError('storage_error', `本地保存失败：${transaction.error?.message || '事务中断'}`, { pause: true }));
            try {
                for (const [name, keys] of Object.entries(deletes || {})) {
                    if (!keys || !keys.length) continue;
                    const store = transaction.objectStore(name);
                    for (const key of keys) store.delete(key);
                }
                for (const [name, rows] of Object.entries(puts || {})) {
                    if (!rows || !rows.length) continue;
                    const store = transaction.objectStore(name);
                    for (const row of rows) store.put(row);
                }
            } catch (error) { try{transaction.abort();}catch(_){} reject(storageProblem(new ExporterError('storage_error',error.name+' '+error.message,{pause:true}))); }
        });
    }

    async function dbPut(storeName, value) { await dbWrite({ [storeName]: [value] }); return value; }

    async function dbGet(storeName, key) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const request = db.transaction(storeName, 'readonly').objectStore(storeName).get(key);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    async function dbGetMany(storeName, keys) {
        if (!keys || !keys.length) return new Map();
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const map = new Map();
            const tx = db.transaction(storeName, 'readonly');
            const store = tx.objectStore(storeName);
            for (const key of keys) {
                const req = store.get(key);
                req.onsuccess = () => { if (req.result !== undefined) map.set(key, req.result); };
            }
            tx.oncomplete = () => resolve(map);
            tx.onabort = tx.onerror = () => reject(tx.error);
        });
    }

    async function dbGetByBatch(storeName, batchId) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(storeName, 'readonly');
            const index = transaction.objectStore(storeName).index('batch_id');
            const request = index.getAll(IDBKeyRange.only(batchId));
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        });
    }

    async function dbGetByIndex(storeName, indexName, key) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const transaction = db.transaction(storeName, 'readonly');
            const request = transaction.objectStore(storeName).index(indexName).getAll(IDBKeyRange.only(key));
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        });
    }

    async function dbCount(storeName) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const req = db.transaction(storeName, 'readonly').objectStore(storeName).count();
            req.onsuccess = () => resolve(req.result || 0);
            req.onerror = () => reject(req.error);
        });
    }

    function selectActiveSnapshot(snapshot) {
        const { batch } = snapshot;
        const active = Array.isArray(batch?.active_consultation_ids) ? new Set(batch.active_consultation_ids) : null;
        const consultations = active ? snapshot.consultations.filter(row => active.has(row.id)) : snapshot.consultations;
        const chats = new Set(consultations.map(row => row.chat_key).filter(Boolean));
        return { batch, consultations, sessions: snapshot.sessions.filter(row => chats.has(row.chat_key)), messages: snapshot.messages.filter(row => chats.has(row.chat_key)) };
    }

    async function readSnapshot(batchId) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const tx = db.transaction(['batches', 'consultations', 'sessions', 'messages'], 'readonly');
            const result = {};
            const request = tx.objectStore('batches').get(batchId);
            request.onsuccess = () => { result.batch = request.result; };
            for (const name of ['consultations', 'sessions', 'messages']) {
                const req = tx.objectStore(name).index('batch_id').getAll(IDBKeyRange.only(batchId));
                req.onsuccess = () => { result[name] = req.result || []; };
            }
            tx.oncomplete = () => resolve(selectActiveSnapshot(result));
            tx.onabort = tx.onerror = () => reject(tx.error || new Error('读取快照失败'));
        });
    }

    async function dbAll(name) {
        const db = await openDb();
        return new Promise((resolve, reject) => {
            const req = db.transaction(name).objectStore(name).getAll();
            req.onsuccess = () => resolve(req.result || []);
            req.onerror = () => reject(req.error);
        });
    }

    // Micro-batch IndexedDB write buffer: coalesces per-session writes into ~1 transaction per 30 sessions / 1.5s.
    class SessionWriteBuffer {
        constructor(options = {}) {
            this.maxSessions = options.maxSessions || state.config.idbFlushBatchSize || 30;
            this.flushIntervalMs = options.flushIntervalMs || state.config.idbFlushIntervalMs || 1500;
            this.writeFn = options.writeFn || dbWrite;
            this.pendingSessions = [];
            this.pendingMessages = [];
            this.pendingConsultations = [];
            this.pendingCaches = [];
            this.pendingDeleteMsgIds = [];
            this.lastFlushAt = Date.now();
            this.flushing = Promise.resolve();
            this.flushCount = 0;
        }

        enqueue({ session, messages, consultations, cache, deleteMessageIds }) {
            if (session) this.pendingSessions.push(session);
            if (messages && messages.length) this.pendingMessages.push(...messages);
            if (consultations && consultations.length) this.pendingConsultations.push(...consultations);
            if (cache) this.pendingCaches.push(cache);
            if (deleteMessageIds && deleteMessageIds.length) this.pendingDeleteMsgIds.push(...deleteMessageIds);
            const shouldFlush = this.pendingSessions.length >= this.maxSessions
                || (Date.now() - this.lastFlushAt) >= this.flushIntervalMs;
            if (shouldFlush) return this.flush();
            return Promise.resolve();
        }

        flush() {
            if (!this.pendingSessions.length && !this.pendingMessages.length && !this.pendingConsultations.length && !this.pendingCaches.length && !this.pendingDeleteMsgIds.length) {
                return this.flushing;
            }
            const puts = {};
            const deletes = {};
            if (this.pendingSessions.length) puts.sessions = this.pendingSessions;
            if (this.pendingMessages.length) puts.messages = this.pendingMessages;
            if (this.pendingConsultations.length) puts.consultations = this.pendingConsultations;
            if (this.pendingCaches.length) puts.chat_cache = this.pendingCaches;
            if (this.pendingDeleteMsgIds.length) deletes.messages = this.pendingDeleteMsgIds;

            this.pendingSessions = [];
            this.pendingMessages = [];
            this.pendingConsultations = [];
            this.pendingCaches = [];
            this.pendingDeleteMsgIds = [];
            this.lastFlushAt = Date.now();

            this.flushing = this.flushing.then(async () => {
                await this.writeFn(puts, deletes);
                this.flushCount += 1;
            });
            return this.flushing;
        }
    }

    // AIMD Adaptive Concurrency & Smooth Token-Bucket Pacer
    class AdaptivePacer {
        constructor(options = {}) {
            this.minConcurrency = Math.max(1, Number(options.minConcurrency) || 1);
            this.maxConcurrency = Math.max(this.minConcurrency, Number(options.maxConcurrency) || 8);
            this.concurrency = Math.min(this.maxConcurrency, Math.max(this.minConcurrency, Number(options.initialConcurrency) || 6));
            this.minDispatchGapMs = Math.max(0, Number(options.minDispatchGapMs) || 45);
            this.growEvery = Math.max(5, Number(options.growEvery) || 25);
            this.successStreak = 0;
            this.nextDispatchAt = 0;
            this.activeCount = 0;
            this.waiters = [];
        }

        async acquire() {
            while (this.activeCount >= this.concurrency) {
                await new Promise(resolve => this.waiters.push(resolve));
            }
            this.activeCount += 1;
            if (this.minDispatchGapMs > 0) {
                const now = Date.now();
                const target = Math.max(now, this.nextDispatchAt);
                this.nextDispatchAt = target + this.minDispatchGapMs;
                const waitMs = target - now;
                if (waitMs > 0) await sleep(waitMs);
            }
        }

        release() {
            this.activeCount = Math.max(0, this.activeCount - 1);
            while (this.waiters.length && this.activeCount < this.concurrency) {
                const next = this.waiters.shift();
                next();
            }
        }

        onSuccess() {
            this.successStreak += 1;
            if (this.successStreak >= this.growEvery && this.concurrency < this.maxConcurrency) {
                this.concurrency += 1;
                this.successStreak = 0;
                state.adaptiveConcurrency = this.concurrency;
                while (this.waiters.length && this.activeCount < this.concurrency) {
                    const next = this.waiters.shift();
                    next();
                }
            }
        }

        onThrottle() {
            this.successStreak = 0;
            this.concurrency = Math.max(this.minConcurrency, Math.floor(this.concurrency / 2));
            state.adaptiveConcurrency = this.concurrency;
        }
    }

    function isBusy() { return Boolean(changing || state.runningPromise || state.queueRunningPromise || state.exportBusy || state.restoring); }

    async function exclusiveTask(operation) {
        if (typeof navigator === 'undefined' || !navigator.locks?.request) throw new ExporterError('locks_unavailable', '当前浏览器不支持任务锁，请使用新版 Chrome 或 Edge', { pause: true });
        return navigator.locks.request('sycm-exporter-task', { ifAvailable: true }, lock => {
            if (!lock) throw new ExporterError('task_locked', '另一标签页正在采集或导出，请等待它结束', { pause: true });
            return operation();
        });
    }

    function detectPageFromSignals(signals, pageText) {
        const normalizedSignals = Array.isArray(signals) ? signals : [];
        const active = normalizedSignals.find(signal => signal?.active && PERFORMANCE_PAGES.some(page => page.label === cleanText(signal.label)));
        if (active) return PERFORMANCE_PAGES.find(page => page.label === cleanText(active.label));
        const text = cleanText(pageText);
        const markerMatch = PERFORMANCE_PAGES
            .map(page => ({ page, count: page.markers.filter(marker => text.includes(marker)).length }))
            .sort((left, right) => right.count - left.count)[0];
        return markerMatch?.count ? markerMatch.page : { key: 'unknown', label: '未识别页面', markers: [] };
    }

    function elementLooksActive(element) {
        for (let current = element, depth = 0; current && depth < 4; current = current.parentElement, depth += 1) {
            if (current.getAttribute?.('aria-selected') === 'true' || current.hasAttribute?.('aria-current')) return true;
            if (current.getAttribute?.('data-active') === 'true') return true;
            if (/(^|\s)(active|selected|current|checked)(\s|$)/i.test(String(current.className || ''))) return true;
        }
        return false;
    }

    function detectCurrentPerformancePage() {
        if (typeof document === 'undefined') return { key: 'unknown', label: '未识别页面', markers: [] };
        const labels = new Set(PERFORMANCE_PAGES.map(page => page.label));
        const signals = Array.from(document.querySelectorAll('a,button,[role="tab"],div,span'))
            .map(element => ({ element, label: cleanText(element.textContent) }))
            .filter(item => labels.has(item.label))
            .map(item => ({ label: item.label, active: elementLooksActive(item.element) }));
        return detectPageFromSignals(signals, document.body?.innerText || '');
    }

    function sanitizeDiagnosticValue(key, value) {
        if (!value) return '';
        return /(date|page|size|status|type|sort|order|range|scene|tab)/i.test(key)
            ? cleanText(value).slice(0, 80)
            : '[present]';
    }

    function sanitizeRequestParameters(entries) {
        const parameters = {};
        for (const [key, value] of entries || []) parameters[key] = sanitizeDiagnosticValue(key, value);
        return { parameter_names: Object.keys(parameters).sort(), parameters };
    }

    function describeRequestBody(body) {
        if (body == null) return null;
        try {
            if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
                return { type: 'urlencoded', ...sanitizeRequestParameters(body.entries()) };
            }
            if (typeof FormData !== 'undefined' && body instanceof FormData) {
                return { type: 'form_data', ...sanitizeRequestParameters(Array.from(body.entries()).map(([key, value]) => [key, typeof value === 'string' ? value : '[file]'])) };
            }
            if (typeof body === 'string') {
                const text = body.trim();
                if (!text) return { type: 'empty' };
                if (text.startsWith('{')) {
                    const parsed = JSON.parse(text);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { type: 'json', ...sanitizeRequestParameters(Object.entries(parsed)) };
                }
                return { type: 'text_or_urlencoded', ...sanitizeRequestParameters(new URLSearchParams(text).entries()) };
            }
        } catch (_) { /* shape only */ }
        return { type: Object.prototype.toString.call(body).slice(8, -1).toLowerCase() };
    }

    function recordObservedRequest(method, rawUrl, body) {
        try {
            const url = new URL(rawUrl, location.href);
            if (!isAllowedRequestUrl(url, location.origin)) return null;
            const query = sanitizeRequestParameters(url.searchParams.entries());
            const record = {
                sequence: state.observedRequests.length,
                startedAt: typeof performance !== 'undefined' ? performance.now() : 0,
                method: cleanText(method || 'GET').toUpperCase(),
                origin: url.origin,
                same_origin: url.origin === location.origin,
                pathname: url.pathname,
                query,
                body: describeRequestBody(body),
                http_status: null,
                response_schema: null
            };
            Object.defineProperty(record, '_rawUrl', { value: url.toString(), enumerable: false });
            state.observedRequests.push(record);
            if (state.observedRequests.length > 100) state.observedRequests.shift();
            return record;
        } catch (_) {
            return null;
        }
    }

    function installNetworkObserver() {
        if (state.networkObserverInstalled || typeof window === 'undefined') return;
        state.networkObserverInstalled = true;
        if (typeof performance?.setResourceTimingBufferSize === 'function') performance.setResourceTimingBufferSize(2000);
        if (typeof window.fetch === 'function') {
            const originalFetch = window.fetch;
            window.fetch = function observedFetch(input, init) {
                const rawUrl = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
                const method = init?.method || input?.method || 'GET';
                const record = recordObservedRequest(method, rawUrl, init?.body);
                const promise = originalFetch.apply(this, arguments);
                promise.then(response => {
                    if (!record) return;
                    record.http_status = response.status;
                    onListResponse(record);
                    const contentType = response.headers?.get('content-type') || '';
                    if (/json/i.test(contentType)) response.clone().json().then(payload => { record.response_schema = describeDiagnosticSchema(payload); }).catch(() => {});
                }).catch(() => {});
                return promise;
            };
        }
        if (typeof XMLHttpRequest !== 'undefined') {
            const originalOpen = XMLHttpRequest.prototype.open;
            const originalSend = XMLHttpRequest.prototype.send;
            XMLHttpRequest.prototype.open = function observedOpen(method, url) {
                this.__sycmObservedMethod = method;
                this.__sycmObservedUrl = url;
                return originalOpen.apply(this, arguments);
            };
            XMLHttpRequest.prototype.send = function observedSend(body) {
                const record = recordObservedRequest(this.__sycmObservedMethod, this.__sycmObservedUrl, body);
                if (record) this.addEventListener('load', () => {
                    record.http_status = this.status;
                    onListResponse(record);
                    try {
                        const payload = this.responseType === 'json' ? this.response : JSON.parse(this.responseText);
                        record.response_schema = describeDiagnosticSchema(payload);
                    } catch (_) { /* non-JSON response */ }
                }, { once: true });
                return originalSend.apply(this, arguments);
            };
        }
    }

    function summarizeApiResources(resourceNames, origin) {
        return (resourceNames || []).map((name, sequence) => {
            try {
                const url = new URL(name, origin);
                if (url.origin !== origin || !url.pathname.startsWith('/csp/api/')) return null;
                const parameters = {};
                for (const [key, value] of url.searchParams.entries()) parameters[key] = sanitizeDiagnosticValue(key, value);
                return { sequence, pathname: url.pathname, parameter_names: Object.keys(parameters).sort(), parameters };
            } catch (_) {
                return null;
            }
        }).filter(Boolean).slice(-80);
    }

    function summarizeDataResources(entries, pageOrigin) {
        return (entries || []).map((entry, sequence) => {
            try {
                const initiatorType = cleanText(entry?.initiatorType);
                if (!['fetch', 'xmlhttprequest'].includes(initiatorType)) return null;
                const url = new URL(entry.name, pageOrigin);
                const query = sanitizeRequestParameters(url.searchParams.entries());
                return {
                    sequence,
                    initiator_type: initiatorType,
                    origin: url.origin,
                    same_origin: url.origin === pageOrigin,
                    pathname: url.pathname,
                    ...query
                };
            } catch (_) {
                return null;
            }
        }).filter(Boolean).slice(-100);
    }

    function currentApiResources() {
        const resourceNames = typeof performance?.getEntriesByType === 'function'
            ? performance.getEntriesByType('resource').map(entry => entry.name)
            : [];
        return summarizeApiResources(resourceNames, location.origin);
    }

    function currentDataResources() {
        const entries = typeof performance?.getEntriesByType === 'function'
            ? performance.getEntriesByType('resource')
            : [];
        return summarizeDataResources(entries, location.origin);
    }

    function describeDiagnosticSchema(value, depth) {
        const level = Number(depth || 0);
        if (level >= 7) return { type: 'truncated' };
        if (value === null) return { type: 'null' };
        if (Array.isArray(value)) {
            return {
                type: 'array',
                length: value.length,
                item: value.length ? describeDiagnosticSchema(value[0], level + 1) : null
            };
        }
        if (typeof value === 'object') {
            const fields = {};
            for (const key of Object.keys(value).sort()) fields[key] = describeDiagnosticSchema(value[key], level + 1);
            return { type: 'object', fields };
        }
        if (typeof value === 'string') {
            let format = 'text';
            if (!value) format = 'empty';
            else if (/^https?:\/\//i.test(value) || /^\/\//.test(value)) format = 'url';
            else if (/^20\d{2}[-/]?\d{2}[-/]?\d{2}(?:[ T]\d{2}:\d{2})?/.test(value)) format = 'date_or_time';
            else if (/^\d{5,}$/.test(value)) format = 'numeric_identifier';
            return { type: 'string', format, length: value.length };
        }
        return { type: typeof value };
    }

    function latestResourceUrlForPath(pathname) {
        if (!pathname || typeof performance === 'undefined' || typeof performance.getEntriesByType !== 'function') return null;
        const resource = performance.getEntriesByType('resource').filter(entry => {
            try { const url = new URL(entry.name, location.href); return url.origin === location.origin && url.pathname === pathname; }
            catch (_) { return false; }
        }).sort((a, b) => a.startTime - b.startTime).pop();
        const observed = [...state.observedRequests].reverse().find(record => record.pathname === pathname && record.method === 'GET' && record._rawUrl);
        if (observed && (!resource || observed.startedAt > resource.startTime)) return new URL(observed._rawUrl, location.href);
        return resource ? new URL(resource.name, location.href) : (observed ? new URL(observed._rawUrl, location.href) : null);
    }

    async function probeCurrentPageSchema(currentPage) {
        const pathname = DIAGNOSTIC_LIST_PATHS[currentPage?.key];
        if (!pathname) return { status: 'unsupported_page_probe' };
        const url = latestResourceUrlForPath(pathname);
        if (!url) return { status: 'request_not_found', pathname };
        let response;
        try {
            response = await (nativeFetch || fetch)(url.toString(), {
                method: 'GET',
                credentials: 'include',
                headers: { Accept: 'application/json' }
            });
        } catch (error) {
            return { status: 'network_error', pathname, error: cleanText(error.message) };
        }
        let payload;
        try {
            payload = await response.json();
        } catch (_) {
            return { status: 'non_json_response', pathname, http_status: response.status };
        }
        return {
            status: response.ok ? 'ok' : 'http_error',
            pathname,
            http_status: response.status,
            parameter_names: Array.from(url.searchParams.keys()).sort(),
            response_schema: describeDiagnosticSchema(payload)
        };
    }

    function queryFromUrl(pageKey, resource) {
        const adapter = PAGE_ADAPTERS[pageKey];
        const label = PERFORMANCE_PAGES.find(page => page.key === pageKey)?.label || '绩效明细';
        if (!adapter) throw new ExporterError('unsupported_page', `${label}尚未配置正式查询适配`);
        if (!resource) throw new ExporterError('query_not_found', `未检测到${label}查询。请让页面完成一次查询后重试。`);
        const url = new URL(resource.toString(), location.href);
        const requestToken = url.searchParams.get('token') || '';
        for (const name of ['_', 'token', adapter.pageParam, 'pageSize']) url.searchParams.delete(name);
        const startDate = normalizeDate(url.searchParams.get('startDate'));
        const endDate = normalizeDate(url.searchParams.get('endDate'));
        if (!startDate || !endDate) throw new ExporterError('invalid_query', `当前${label}请求缺少有效开始或结束日期`);
        const sortedParams = Array.from(url.searchParams.entries()).sort(([a], [b]) => compareAsc(a, b));
        const signature = `${url.pathname}?${new URLSearchParams(sortedParams).toString()}`;
        return { pageKey, source: adapter.source, requestToken, path: url.pathname,
            params: Object.fromEntries(url.searchParams.entries()), signature, startDate, endDate,
            batchId: `sycm_batch_${stableHash(signature)}` };
    }

    function detectExportQuery(pageKey) {
        const adapter = PAGE_ADAPTERS[pageKey];
        if (!adapter) throw new ExporterError('unsupported_page', '当前明细页面尚未适配');
        return queryFromUrl(pageKey, latestResourceUrlForPath(adapter.path));
    }

    // Preserve the existing diagnostic/test entry points.
    function detectCurrentQuery() { return detectExportQuery('product'); }
    function detectPerformanceQuery(pageKey) { return detectExportQuery(pageKey); }
    function detectLostQuery() { return detectExportQuery('lost'); }

    function sortQueueQueries(queries) {
        return [...(queries || [])].sort((left, right) => {
            const leftPriority = QUEUE_PAGE_PRIORITY.indexOf(left.pageKey);
            const rightPriority = QUEUE_PAGE_PRIORITY.indexOf(right.pageKey);
            return (leftPriority < 0 ? 999 : leftPriority) - (rightPriority < 0 ? 999 : rightPriority);
        });
    }

    function scopeQuery(query, rawRows) {
        const sellers = unique(rawRows.map(row => cleanText(row.sellerId)));
        if (sellers.length > 1) throw new ExporterError('mixed_shop', '同一查询返回多个店铺标识，已停止以避免混店', { pause: true });
        const sellerId = sellers[0] || '';
        if (query.shopId && sellerId && query.shopId !== sellerId) throw new ExporterError('shop_changed', '当前登录店铺与队列任务不一致，请切回原店铺', { pause: true });
        const shopId = sellerId || query.shopId || 'unverified';
        return { ...query, params: { ...query.params }, shopId, shopVerified: Boolean(sellerId), batchId: `sycm_batch_${stableHash(`${query.signature}\u001f${shopId}`)}` };
    }

    function savedQuery(query) {
        const params = Object.fromEntries(Object.entries(query.params || {}).filter(([key]) => !/token|cookie|authorization|secret/i.test(key)));
        return { pageKey: query.pageKey, source: query.source, path: query.path, params, signature: query.signature,
            startDate: query.startDate, endDate: query.endDate, shopId: query.shopId || '', batchId: query.batchId,
            status: query.status === 'complete' ? 'complete' : ['running','incomplete','paused','stopped','failed'].includes(query.status) ? 'incomplete' : 'queued' };
    }



    function calculateWorkerCount(total, adaptiveConcurrency, maximum) {
        return Math.max(0, Math.min(Number(total) || 0, Number(adaptiveConcurrency) || 1, Number(maximum) || 1));
    }

    function shouldVerifyInitialEmptyChats(pageKey) {
        return !['product', 'transaction'].includes(pageKey);
    }

    function buildListUrl(query, page, pageSize) {
        const adapter = PAGE_ADAPTERS[query.pageKey];
        const size = Number(pageSize) || detectedListPageSizes.get(query.pageKey) || adapter?.defaultPageSize || 10;
        const url = new URL(query.path || LIST_PATH, location.origin);
        for (const [key, value] of Object.entries(query.params)) url.searchParams.set(key, value);
        if (query.requestToken) url.searchParams.set('token', query.requestToken);
        url.searchParams.set(adapter?.pageParam || 'page', String(page));
        url.searchParams.set('pageSize', String(size));
        return url;
    }

    function buildDetailUrl(dataId, pageNo, requestToken) {
        const url = new URL(DETAIL_PATH, location.origin);
        url.searchParams.set('dataId', dataId);
        url.searchParams.set('dateType', '1');
        url.searchParams.set('endDate', '1');
        url.searchParams.set('dateRange', '1');
        url.searchParams.set('startDate', '1');
        url.searchParams.set('pageNo', String(pageNo));
        if (requestToken) url.searchParams.set('token', requestToken);
        return url;
    }

    function isAllowedRequestUrl(url, origin) {
        const parsed = url instanceof URL ? url : new URL(url, origin);
        return parsed.origin === origin && [DETAIL_PATH, ...Object.values(PAGE_ADAPTERS).map(adapter => adapter.path)].includes(parsed.pathname);
    }

    function assertAllowedUrl(url) {
        const parsed = url instanceof URL ? url : new URL(url, location.origin);
        if (!isAllowedRequestUrl(parsed, location.origin)) {
            throw new ExporterError('blocked_url', `已阻止非白名单请求：${parsed.pathname}`, { pause: true });
        }
        return parsed;
    }

    function validateHttpStatus(status) {
        if ([401, 403].includes(status)) throw new ExporterError('auth_required', `登录或权限失效（HTTP ${status}）`, { pause: true });
        if (status === 429) throw new ExporterError('rate_limited', '接口请求过于频繁（HTTP 429）', { pause: true });
        if (status < 200 || status >= 300) throw new ExporterError('http_error', `接口返回 HTTP ${status}`);
    }

    function validateApiPayload(payload) {
        if (!payload || typeof payload !== 'object') throw new ExporterError('schema_changed', '接口 JSON 不是对象', { pause: true });
        const acceptedCode = payload.code === 0 || payload.code === 200;
        if (!acceptedCode || payload.success === false) {
            throw new ExporterError('api_error', `接口错误：${cleanText(payload.message) || `code=${payload.code}`}`, { pause: true, details: { code: payload.code } });
        }
        return payload;
    }

    async function fetchJson(url) {
        const allowed = assertAllowedUrl(url);
        if (state.fatalError) throw state.fatalError;
        if (state.stopRequested) throw new ExporterError('stopped', '用户已停止任务', { pause: true });
        const controller = new AbortController();
        state.requestControllers.add(controller);
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; controller.abort(); }, 30000);
        try {
            // Use captured nativeFetch to bypass our own window.fetch diagnostic hook.
            const response = await (nativeFetch || fetch)(allowed.toString(), {
                method: 'GET',
                credentials: 'include',
                signal: controller.signal,
                headers: { Accept: 'application/json' }
            });
            validateHttpStatus(response.status);
            let payload;
            try { payload = await response.json(); }
            catch (error) {
                if (controller.signal.aborted) throw error;
                throw new ExporterError('non_json_response', '接口没有返回 JSON，可能已跳转登录或出现安全验证', { pause: true });
            }
            return validateApiPayload(payload);
        } catch (error) {
            if (state.fatalError) throw state.fatalError;
            if (state.stopRequested) throw new ExporterError('stopped', '用户已停止任务', { pause: true });
            if (timedOut) throw new ExporterError('request_timeout', '请求超过30秒，将有限重试');
            if (error instanceof ExporterError) throw error;
            throw new ExporterError('network_error', `网络请求失败：${error.message}`);
        } finally { clearTimeout(timer); state.requestControllers.delete(controller); }
    }

    // Auto-probe largest supported pageSize for a list endpoint (starts from 200 and gracefully falls back on code=400).
    async function fetchFirstListPageWithAutoPageSize(query) {
        const adapter = PAGE_ADAPTERS[query.pageKey];
        const cached = detectedListPageSizes.get(query.pageKey);
        const candidates = cached
            ? [cached, ...LIST_PAGE_SIZE_CANDIDATES.filter(s => s < cached)]
            : LIST_PAGE_SIZE_CANDIDATES.filter(s => s <= (adapter?.defaultPageSize || 200));
        let lastError = null;
        for (const pageSize of candidates) {
            try {
                const payload = await withRetries(() => fetchJson(buildListUrl(query, 1, pageSize)));
                const rows = payload?.data?.[adapter.rowsField];
                const count = Number(payload?.data?.[adapter.countField]);
                if (Array.isArray(rows) && Number.isFinite(count)) {
                    const effectiveSize = count > rows.length && rows.length > 0 ? rows.length : pageSize;
                    detectedListPageSizes.set(query.pageKey, effectiveSize);
                    return { payload, pageSize: effectiveSize };
                }
            } catch (error) {
                lastError = error;
                // Only fall back to smaller pageSize when backend rejects the requested size (e.g. code=400)
                if (error.code === 'api_error' && (error.details?.code === 400 || pageSize > 10)) continue;
                throw error;
            }
        }
        throw lastError || new ExporterError('schema_changed', '列表字段已变化', { pause: true });
    }

    async function withRetries(operation) {
        let lastError;
        for (let attempt = 1; attempt <= state.config.maxRetries; attempt += 1) {
            try {
                return await operation(attempt);
            } catch (error) {
                lastError = error;
                if (error.pause || attempt >= state.config.maxRetries) throw error;
                await cancellableDelay(state.config.retryBaseMs * attempt);
            }
        }
        throw lastError;
    }

    async function cancellableDelay(ms) {
        if (ms <= 0) {
            await stopAtSafePoint();
            return;
        }
        const until = Date.now() + ms;
        while (Date.now() < until) {
            await stopAtSafePoint();
            const remaining = until - Date.now();
            if (remaining <= 0) break;
            await sleep(Math.min(250, remaining));
        }
    }

    async function stopAtSafePoint() {
        if (state.stopRequested) throw new ExporterError('stopped', '用户已停止任务');
        if(state.runningPromise)await guardSpace();
        while (state.pauseRequested) {
            if(state.fatalError)throw state.fatalError;
            state.phase = 'paused';
            setStatus('已暂停；点击“继续采集”恢复，或点击“停止”保存已采集结果。');
            renderControls();
            await sleep(300);
            if (state.stopRequested) throw new ExporterError('stopped', '用户已停止任务');
        }
        if (state.phase === 'paused') state.phase = 'running';
    }

    async function fetchAllConsultations(query, batch, firstPayload, pageSize) {
        const adapter = PAGE_ADAPTERS[query.pageKey];
        const pageLabel = PERFORMANCE_PAGES.find(page => page.key === query.pageKey)?.label || '绩效明细';
        let recheckRound = 0;
        let fetchedPagesCount = 0;
        const fetchPage = async page => {
            await stopAtSafePoint();
            const payload = page === 1 && firstPayload ? firstPayload : await withRetries(() => fetchJson(buildListUrl(query, page, pageSize)));
            if (page === 1 && firstPayload) firstPayload = null;
            const rows = payload?.data?.[adapter.rowsField];
            const count = payload?.data?.[adapter.countField];
            if (!Array.isArray(rows) || !Number.isFinite(Number(count))) {
                throw new ExporterError('schema_changed', `${pageLabel}接口字段已变化`, { pause: true });
            }
            if (rows.some(row => row.sellerId && cleanText(row.sellerId) !== query.shopId)) throw new ExporterError('shop_changed', '读取途中店铺标识变化，已停止', { pause: true });
            fetchedPagesCount += 1;
            const totalEst = Math.max(1, Math.ceil(Number(count) / Math.max(1, pageSize || rows.length || 10)));
            setStatus(recheckRound
                ? `明细冲突复查 ${recheckRound}/2：第 ${page} 页…`
                : `读取${pageLabel}（每页 ${pageSize || rows.length} 条）：已完成 ${Math.min(fetchedPagesCount, totalEst)}/${totalEst} 页…`);
            return { rows, count };
        };
        {
            let checkpoint = batch.product_list_checkpoint;
            if (!checkpoint && batch.list_checkpoint_meta) {
                const pages = (await dbGetByBatch('list_pages', batch.id)).filter(page => page.page <= batch.list_checkpoint_meta.page_count).sort((a, b) => a.page - b.page);
                if (pages.length === batch.list_checkpoint_meta.page_count) checkpoint = { ...batch.list_checkpoint_meta, pages: pages.map(page => page.rows) };
            }
            let persistedPages = batch.product_list_checkpoint ? [] : (checkpoint?.pages || []).slice();
            return collectProductPages(fetchPage, {
                batchId: batch.id,
                normalizeRow: query.pageKey === 'product' ? normalizeConsultation : (row, batchId) => normalizePerformanceRecord(row, batchId, query.pageKey),
                checkpoint: state.forceRefresh ? null : checkpoint,
                maxPages: state.config.maxPages,
                concurrency: state.config.listConcurrency,
                checkpointEvery: 5,
                onCheckpoint: async cp => {
                    const changed = cp.pages.flatMap((rows, index) => !rows || persistedPages[index] === rows ? [] : [{ id: `${batch.id}|${index + 1}`, batch_id: batch.id, page: index + 1, rows }]);
                    batch.list_checkpoint_meta = { version: 1, expectedCount: cp.expectedCount, page_count: cp.pages.filter(Boolean).length, invalidated: Boolean(cp.invalidated) };
                    delete batch.product_list_checkpoint;
                    batch.platform_record_count = cp.expectedCount;
                    batch.list_audit = cp.audit;
                    await dbWrite({ batches: [batch], list_pages: changed });
                    persistedPages = cp.pages.slice();
                },
                onRecheck: (page, round) => { recheckRound = round; }
            });
        }
    }

    async function fetchAllMessages(dataId, query, pacer) {
        return collectPaginatedRows(async pageNo => {
            await stopAtSafePoint();
            if (pacer) await pacer.acquire();
            try {
                const payload = await withRetries(() => fetchJson(buildDetailUrl(dataId, pageNo, query.requestToken)));
                if (!payload?.data || !Array.isArray(payload.data.dataSource)) throw new ExporterError('schema_changed', '聊天明细接口字段已变化', { pause: true });
                if (pacer) pacer.onSuccess();
                return { rows: payload.data.dataSource, count: payload.data.count };
            } catch (error) {
                if (pacer && ['rate_limited', 'request_timeout', 'http_error', 'network_error'].includes(error.code)) {
                    pacer.onThrottle();
                }
                throw error;
            } finally {
                if (pacer) pacer.release();
            }
        }, { maxPages: 1000, concurrency: state.config.detailPageConcurrency });
    }

    function canonicalCacheMessages(messages) {
        return (messages || []).map(({ id, batch_id, query_date, query_start_date, query_end_date, ...message }) => message);
    }

    function materializeCacheMessages(cache, batch) {
        return (cache.messages || []).map(message => ({
            ...message,
            id: buildBatchMessageId(batch.id, message.chat_key || cache.chat_key, message.global_message_id),
            batch_id: batch.id,
            query_date: batch.query_start_date === batch.query_end_date ? batch.query_start_date : '',
            query_start_date: batch.query_start_date,
            query_end_date: batch.query_end_date
        }));
    }

    async function ensureLegacyCacheCheck() {
        if (state.legacyCacheChecked) return;
        const flag = await dbGet('settings', 'v2_legacy_cache_checked').catch(() => null);
        if (flag?.done) {
            state.legacyCacheChecked = true;
            state.hasLegacyUnbackfilledSessions = false;
            return;
        }
        const [sessCount, cacheCount] = await Promise.all([dbCount('sessions'), dbCount('chat_cache')]);
        // Only fall back to legacy sessions/messages index scan if sessions exist while chat_cache is empty (1.6.x upgrade case).
        state.hasLegacyUnbackfilledSessions = sessCount > 0 && cacheCount === 0;
        state.legacyCacheChecked = true;
        if (!state.hasLegacyUnbackfilledSessions) {
            await dbPut('settings', { id: 'v2_legacy_cache_checked', done: true }).catch(() => {});
        }
    }

    async function loadSharedChatCache(chatKey, dataId, prefetchedCacheMap) {
        const direct = prefetchedCacheMap ? prefetchedCacheMap.get(chatKey) : await dbGet('chat_cache', chatKey);
        if (cacheReusable(direct, dataId, Date.now(), state.forceRefresh)) return direct;
        if (!state.hasLegacyUnbackfilledSessions) return null;
        const priorSessions = (await dbGetByIndex('sessions', 'chat_key', chatKey))
            .filter(session => session.data_id === dataId && TERMINAL_SESSION_STATUSES.has(session.status))
            .sort((left, right) => compareAsc(cleanText(right.captured_at), cleanText(left.captured_at)));
        if (!priorSessions.length) return null;
        const priorMessages = await dbGetByIndex('messages', 'chat_key', chatKey);
        for (const session of priorSessions) {
            const messages = priorMessages.filter(message => message.batch_id === session.batch_id);
            const cache = cacheFromSession(session, messages);
            if (!cacheReusable(cache, dataId, Date.now(), state.forceRefresh)) continue;
            await dbPut('chat_cache', cache);
            return cache;
        }
        return null;
    }

    function cacheFromSession(session, messages) {
        return {
            chat_key: session.chat_key,
            data_id: session.data_id,
            status: session.status,
            buyer_raw: session.buyer_raw || '',
            source_message_count: session.source_message_count,
            message_count: Number(session.message_count || 0),
            buyer_message_count: Number(session.buyer_message_count || 0),
            seller_message_count: Number(session.seller_message_count || 0),
            first_message_time: session.first_message_time || '',
            last_message_time: session.last_message_time || '',
            messages: canonicalCacheMessages(messages),
            cached_at: session.source_captured_at || session.captured_at,
            source_captured_at: session.source_captured_at || session.captured_at,
            parser_version: session.parser_version,
            app_version: session.app_version,
            source_batch_id: session.cache_source_batch_id || session.batch_id
        };
    }

    function cacheReusable(cache, dataId, now = Date.now(), force = false) {
        if (force || !cache || cache.data_id !== dataId || !TERMINAL_SESSION_STATUSES.has(cache.status)) return false;
        const versionOk = cache.parser_version === PARSER_VERSION || (!cache.parser_version && /^1\.6\.[345]-internal$/.test(cache.app_version || ''));
        if (!versionOk || !Number.isInteger(cache.source_message_count) || cache.message_count !== cache.source_message_count || cache.messages?.length !== cache.message_count) return false;
        if (cache.status === 'empty' && cache.message_count !== 0) return false;
        const captured = Date.parse(cache.source_captured_at || cache.cached_at);
        const day = normalizeDate(dataId.split('_')[0]);
        const recent = !day || now - Date.parse(`${day}T23:59:59+08:00`) < 3 * 86400000;
        // Historical chats (>3 days ago) are immutable; keep cached for 30 days unless forceRefresh is checked.
        const ttl = cache.status === 'empty' ? 15 * 60000 : recent ? 30 * 60000 : 30 * 86400000;
        return Number.isFinite(captured) && now >= captured && now - captured <= ttl;
    }

    async function processSession(batch, group, retryFailed, query, runtime) {
        const first = group[0];
        const sessionId = `${batch.id}|${first.chat_key}`;
        const existing = runtime.existingSessionsMap.get(first.chat_key);
        if (existing?.status === 'failed' && !retryFailed) return existing;
        const base = {
            id: sessionId,
            batch_id: batch.id,
            source: 'sycm',
            data_id: first.data_id,
            chat_key: first.chat_key,
            consultation_date: first.consultation_date,
            buyer_masked: first.buyer_masked,
            buyer_raw: existing?.buyer_raw || '',
            buyer_anonymous: first.buyer_anonymous,
            seller_id: first.seller_id,
            staff_account_id: first.staff_account_id,
            staff_account_name: first.staff_account_name,
            staff_display_name: first.staff_display_name,
            associated_product_count: new Set(group.map(row => row.product_id).filter(Boolean)).size,
            associated_product_ids: unique(group.map(row => row.product_id)),
            status: 'processing',
            message_count: 0,
            buyer_message_count: 0,
            seller_message_count: 0,
            first_message_time: '',
            last_message_time: '',
            retry_count: Number(existing?.retry_count || 0) + 1,
            failure_reason: '',
            captured_at: '',
            cache_hit: false
        };

        const cache = await loadSharedChatCache(first.chat_key, first.data_id, runtime.prefetchedCacheMap);
        const priorMsgIds = runtime.existingMsgIdsByChat.get(first.chat_key) || [];
        if (cache) {
            const messages = materializeCacheMessages(cache, batch);
            const cachedSession = {
                ...base,
                buyer_raw: cache.buyer_raw,
                status: cache.status,
                source_message_count: cache.source_message_count,
                message_count: cache.message_count,
                buyer_message_count: cache.buyer_message_count,
                seller_message_count: cache.seller_message_count,
                first_message_time: cache.first_message_time,
                last_message_time: cache.last_message_time,
                retry_count: Number(existing?.retry_count || 0),
                captured_at: new Date().toISOString(),
                source_captured_at: cache.source_captured_at || cache.cached_at,
                parser_version: PARSER_VERSION,
                app_version: APP_VERSION,
                cache_hit: true,
                cache_source_batch_id: cache.source_batch_id || ''
            };
            const consultations = group.map(row => ({ ...row, buyer_raw: cachedSession.buyer_raw, capture_status: cachedSession.status, failure_reason: '', captured_at: cachedSession.captured_at }));
            await runtime.writeBuffer.enqueue({
                session: cachedSession,
                messages,
                consultations,
                deleteMessageIds: priorMsgIds
            });
            runtime.existingMsgIdsByChat.set(first.chat_key, messages.map(m => m.id));
            return { ...cachedSession, network_requested: false };
        }

        // No redundant 'processing' IDB write before network call.
        try {
            const result = await fetchAllMessages(first.data_id, query, runtime.pacer);
            const firstMessage = result.rows[0] || {};
            const sellerContext = {
                sellerNick: cleanText(firstMessage.sellerNick),
                accountNick: cleanText(firstMessage.accountNick || first.staff_account_name),
                staffDisplayName: first.staff_display_name,
                sellerDisplayName: first.staff_display_name
            };
            const buyerRaw = inferBuyerRaw(result.rows, sellerContext);
            const context = {
                ...sellerContext,
                batchId: batch.id,
                dataId: first.data_id,
                chatKey: first.chat_key,
                buyerRaw,
                buyerMasked: first.buyer_masked,
                buyerAnonymous: first.buyer_anonymous,
                accountId: first.staff_account_id,
                sellerId: first.seller_id,
                queryStartDate: batch.query_start_date,
                queryEndDate: batch.query_end_date
            };
            const normalized = result.rows.map(row => normalizeMessage(row, context));
            const deduped = Array.from(new Map(normalized.map(message => [message.global_message_id, message])).values());
            const timestamps = deduped.map(message => message.timestamp).filter(Boolean).sort(compareAsc);
            const nowIso = new Date().toISOString();
            const session = {
                ...base,
                buyer_raw: buyerRaw,
                status: deduped.length ? 'success' : 'empty',
                source_message_count: result.expectedCount,
                message_count: deduped.length,
                duplicate_message_count: normalized.length - deduped.length,
                buyer_message_count: deduped.filter(message => message.sender_role === 'buyer').length,
                seller_message_count: deduped.filter(message => message.sender_role === 'seller').length,
                first_message_time: timestamps[0] || '',
                last_message_time: timestamps[timestamps.length - 1] || '',
                captured_at: nowIso,
                source_captured_at: nowIso,
                parser_version: PARSER_VERSION,
                app_version: APP_VERSION
            };
            if (session.message_count !== result.expectedCount) throw new ExporterError('message_count_mismatch', `聊天声明 ${result.expectedCount} 条，去重后保存 ${session.message_count} 条`, { pause: true });
            const consultations = group.map(row => ({ ...row, buyer_raw: session.buyer_raw, capture_status: session.status, failure_reason: '', captured_at: session.captured_at }));
            const cacheEntry = cacheFromSession(session, deduped);
            await runtime.writeBuffer.enqueue({
                session,
                messages: deduped,
                consultations,
                cache: cacheEntry,
                deleteMessageIds: priorMsgIds
            });
            runtime.existingMsgIdsByChat.set(first.chat_key, deduped.map(m => m.id));
            return { ...session, network_requested: true };
        } catch (error) {
            if (error.code==='storage_error'||error.code==='storage_full'||storageProblem(error)!==error)throw storageProblem(error);
            if (error.code === 'stopped') {
                const pending = { ...base, status: 'pending', failure_reason: '', captured_at: new Date().toISOString() };
                await runtime.writeBuffer.enqueue({
                    session: pending,
                    consultations: group.map(row => ({ ...row, capture_status: 'pending', failure_reason: '' }))
                });
                throw error;
            }
            const failed = {
                ...base,
                status: 'failed',
                failure_reason: `${error.code || 'error'}: ${error.message}`,
                captured_at: new Date().toISOString()
            };
            await runtime.writeBuffer.enqueue({
                session: failed,
                consultations: group.map(row => ({ ...row, capture_status: 'failed', failure_reason: failed.failure_reason }))
            });
            error.chatRecorded = true;
            throw error;
        }
    }

    async function runExport(retryFailed, explicitQuery) {
        if (state.runningPromise) return state.runningPromise;
        if (state.exportBusy || state.restoring) throw new ExporterError('busy', '当前正在导出或恢复队列');
        state.pauseRequested = false;
        state.stopRequested = false;
        state.fatalError = null;
        state.phase = 'running';
        state.lastError = '';
        state.forceRefresh = Boolean(state.modal?.querySelector('[data-role="force-refresh"]')?.checked);
        let activeBatchId = '';
        state.runningPromise = exclusiveTask(async () => {
            await guardSpace(true);
            const pageKey = explicitQuery?.pageKey || state.currentPage?.key || detectCurrentPerformancePage().key;
            const selected = explicitQuery || state.currentQuery || detectExportQuery(pageKey);
            const pendingQuery = { ...selected, params: { ...selected.params } };
            pendingQuery.requestToken = latestResourceUrlForPath(pendingQuery.path)?.searchParams.get('token') || pendingQuery.requestToken || '';
            setStatus('正在核对店铺与接口最佳分页…');
            const { payload: firstPayload, pageSize } = await fetchFirstListPageWithAutoPageSize(pendingQuery);
            const firstRows = firstPayload?.data?.[PAGE_ADAPTERS[pageKey].rowsField];
            if (!Array.isArray(firstRows)) throw new ExporterError('schema_changed', '列表字段已变化', { pause: true });
            const query = scopeQuery(pendingQuery, firstRows);
            Object.freeze(query.params);
            Object.freeze(query);
            state.runningQuery = query;
            activeBatchId = query.batchId;
            if (explicitQuery) { Object.assign(explicitQuery, savedQuery(query), { status: 'running' }); await persistQueue(); }
            state.currentPage = PERFORMANCE_PAGES.find(page => page.key === query.pageKey) || state.currentPage;
            state.currentQuery = query;
            state.currentBatchId = query.batchId;
            renderQuery(query);
            let batch = await dbGet('batches', query.batchId);
            const resumeFailed = true;
            const resuming = batch && batch.status!=='complete' && !state.forceRefresh;
            batch = {
                ...(batch || {}),
                id: query.batchId,
                source: query.source,
                page_key: query.pageKey,
                app_version: APP_VERSION,
                schema_version: DATA_SCHEMA_VERSION,
                query_signature: query.signature,
                query_params: query.params,
                query_start_date: query.startDate,
                query_end_date: query.endDate,
                shop_id: query.shopId,
                shop_verified: query.shopVerified,
                status: 'running',
                started_at: batch?.started_at || new Date().toISOString(),
                updated_at: new Date().toISOString(),
                completed_at: '',
                platform_record_count: Number(batch?.platform_record_count || 0),
                failure_reason: ''
            };
            await dbPut('batches', batch);
            const listResult = await fetchAllConsultations(query, batch, firstPayload, pageSize);
            batch.platform_record_count = listResult.expectedCount;
            batch.updated_at = new Date().toISOString();
            const normalizedRows = listResult.normalizedRows || listResult.rows.map(row => query.pageKey === 'product'
                ? normalizeConsultation(row, batch.id)
                : normalizePerformanceRecord(row, batch.id, query.pageKey));
            const uniqueRows = Array.from(new Map(normalizedRows.map(row => [row.id, row])).values());
            if (uniqueRows.length !== listResult.expectedCount && !listResult.audit) throw new ExporterError('duplicate_records', `平台返回 ${listResult.expectedCount} 条，但唯一明细记录为 ${uniqueRows.length} 条`, { pause: true });
            batch.active_consultation_ids = uniqueRows.map(row => row.id);
            batch.snapshot_at = new Date().toISOString();
            await dbWrite({ batches: [batch], consultations: uniqueRows });

            const linkedRecordCount = uniqueRows.filter(row => row.chat_key).length;
            const silentRecordCount = uniqueRows.filter(row => row.capture_status === 'silent_no_chat').length;
            if (uniqueRows.length && !linkedRecordCount && !silentRecordCount && query.pageKey !== 'after_sale') {
                const pageLabel = PERFORMANCE_PAGES.find(page => page.key === query.pageKey)?.label || '绩效明细';
                throw new ExporterError('chat_key_fields_missing', `${pageLabel}${uniqueRows.length}条记录均缺少聊天关联字段；记录已保存，但聊天采集已暂停`, { pause: true });
            }

            const groups = new Map();
            for (const row of uniqueRows) {
                if (!row.chat_key) continue;
                let arr = groups.get(row.chat_key);
                if (!arr) { arr = []; groups.set(row.chat_key, arr); }
                arr.push(row);
            }
            const groupedRows = Array.from(groups.values());
            const chatKeys = Array.from(groups.keys());

            // Preload existing batch sessions, batch message IDs, and shared chat_cache in bulk (3 IDB transactions total vs ~11,000).
            setStatus(`预加载本地缓存（${chatKeys.length} 个会话，已跳过 ${silentRecordCount} 条静默单）…`);
            await ensureLegacyCacheCheck();
            const [existingSessions, existingBatchMessages, prefetchedCacheMap] = await Promise.all([
                dbGetByBatch('sessions', batch.id),
                dbGetByBatch('messages', batch.id),
                state.forceRefresh ? Promise.resolve(new Map()) : dbGetMany('chat_cache', chatKeys)
            ]);
            const existingSessionsMap = new Map(existingSessions.map(s => [s.chat_key, s]));
            const existingMsgIdsByChat = new Map();
            for (const m of existingBatchMessages) {
                let ids = existingMsgIdsByChat.get(m.chat_key);
                if (!ids) { ids = []; existingMsgIdsByChat.set(m.chat_key, ids); }
                ids.push(m.id);
            }

            const pacer = new AdaptivePacer({
                initialConcurrency: Math.min(state.adaptiveConcurrency, state.config.maxConcurrency),
                maxConcurrency: state.config.maxConcurrency,
                minDispatchGapMs: state.config.minDispatchGapMs,
                growEvery: state.config.aimdGrowEvery
            });
            state.adaptiveConcurrency = pacer.concurrency;
            const verified=new Set();
            if(resuming)for(const existing of existingSessions){
                const key=existing.chat_key;
                const count=existingMsgIdsByChat.get(key)?.length||0;
                if(existing.status==='success' && count>0 && count===existing.message_count &&
                    existing.data_id===groups.get(key)?.[0]?.data_id &&
                    cacheReusable({...existing,messages:{length:count},cached_at:existing.captured_at},existing.data_id))verified.add(key);
            }
            const writeBuffer = new SessionWriteBuffer({maxSessions:12,flushIntervalMs:1000});
            const runtime = { existingSessionsMap, existingMsgIdsByChat, prefetchedCacheMap, pacer, writeBuffer };

            let nextIndex = 0;
            let completedCount = 0;
            let cacheHitCount = 0;
            let successfulChatCount = 0;
            let initialEmptyChatCount = 0;
            let fatalError = null;
            let lastUiUpdate = 0;
            state.progress = { total: groups.size, completed: 0, success: 0, empty: 0, failed: 0, messages: 0, cache: 0, silent: silentRecordCount, records: uniqueRows.length, expected: listResult.expectedCount };
            renderProgress();

            const worker = async () => {
                while (!fatalError) {
                    await stopAtSafePoint();
                    const groupIndex = nextIndex;
                    nextIndex += 1;
                    if (groupIndex >= groupedRows.length) return;
                    const group = groupedRows[groupIndex];
                    try {
                        let session;
                        if(verified.has(group[0].chat_key)){
                            const saved=existingSessionsMap.get(group[0].chat_key);
                            session={...saved,cache_hit:true};
                            await writeBuffer.enqueue({consultations:group.map(row=>({...row,buyer_raw:saved.buyer_raw,capture_status:saved.status,failure_reason:'',captured_at:saved.captured_at}))});
                        }else session=await processSession(batch, group, resumeFailed, query, runtime);
                        if (session?.status === 'success') state.progress.success += 1;
                        if (session?.status === 'empty') state.progress.empty += 1;
                        if (session?.status === 'failed') state.progress.failed += 1;
                        state.progress.messages += session?.message_count || 0;
                        if (session?.cache_hit) cacheHitCount += 1;
                        if (session?.status === 'success') successfulChatCount += 1;
                        if (session?.status === 'empty' && successfulChatCount === 0) initialEmptyChatCount += 1;
                        if (shouldVerifyInitialEmptyChats(query.pageKey) && initialEmptyChatCount >= 3 && successfulChatCount === 0) {
                            throw new ExporterError('chat_key_unverified', `连续3条${PERFORMANCE_PAGES.find(page => page.key === query.pageKey)?.label || '绩效'}记录均返回空聊天，关联键可能不匹配，已自动暂停`, { pause: true });
                        }
                    } catch (error) {
                        if (error.pause || error.code === 'stopped' || !error.chatRecorded) {
                            fatalError ||= error;
                            state.fatalError = fatalError;
                            for (const controller of state.requestControllers) controller.abort();
                            throw error;
                        }
                        state.progress.failed += 1;
                    }
                    completedCount += 1;
                    state.progress.completed = completedCount;
                    state.progress.cache = cacheHitCount;
                    const now = Date.now();
                    if (now - lastUiUpdate >= 120 || completedCount === groups.size) {
                        lastUiUpdate = now;
                        setStatus(`采集聊天 ${completedCount}/${groups.size} ｜ 缓存命中 ${cacheHitCount} ｜ 并发 ${pacer.concurrency}${batch.list_audit?.unresolved_groups ? ' ｜ 明细存在冲突，本批暂不完整' : ''}`);
                        renderProgress();
                    }
                }
            };

            const workerCount = calculateWorkerCount(groupedRows.length, state.config.maxConcurrency, state.config.maxConcurrency);
            const workerResults = await Promise.allSettled(Array.from({ length: workerCount }, () => worker()));
            await writeBuffer.flush();
            if (fatalError) throw fatalError;
            const rejectedWorker = workerResults.find(result => result.status === 'rejected');
            if (rejectedWorker) throw rejectedWorker.reason;

            const { consultations, sessions, messages } = await readSnapshot(batch.id);
            const summary = summarizeCompleteness(batch, consultations, sessions, messages);
            const listWarning = summary.list_conflict_count ? `已采集可识别会话；明细仍有 ${summary.list_conflict_count} 组冲突，保存 ${consultations.length}/${batch.platform_record_count} 条。本批不完整，可下载现有数据及诊断。` : '';
            batch.status = summary.complete ? 'complete' : 'incomplete';
            batch.failure_reason = listWarning || (!summary.complete ? `失败${summary.failed_count}，未处理${summary.unprocessed_count}，消息异常${summary.message_mismatch_count}${batch.shop_verified ? '' : '，店铺未确认'}` : '');
            batch.completed_at = summary.complete ? new Date().toISOString() : '';
            batch.updated_at = new Date().toISOString();
            await dbPut('batches', batch);
            state.phase = summary.complete ? 'complete' : 'idle';
            const incompleteReason = `${batch.failure_reason}。可下载不完整数据包，或继续重试。`;
            setStatus(summary.complete ? '采集完成，完整性检查通过。' : incompleteReason, !summary.complete);
            await refreshSummary({ batch, consultations, sessions, messages });
        }).catch(async error => {
            state.lastError = `${error.code || 'error'}: ${error.message}`;
            error=storageProblem(error);
            state.lastError=error.message;
            if (error.code === 'rate_limited') state.adaptiveConcurrency = Math.max(1, Math.floor(state.adaptiveConcurrency / 2));
            if (error.code === 'stopped') state.phase = 'stopped';
            else if (error.pause) state.phase = 'paused';
            else state.phase = 'idle';
            const batch = activeBatchId ? await dbGet('batches', activeBatchId).catch(() => null) : null;
            if (batch && error.code!=='storage_full') await dbPut('batches', { ...batch, status: state.phase, failure_reason: state.lastError, updated_at: new Date().toISOString() }).catch(()=>{});
            setStatus(error.message, true);
            if (activeBatchId) await refreshSummary().catch(() => {});
        }).finally(() => {
            state.runningPromise = null;
            state.runningQuery = null;
            state.progress = null;
            state.fatalError = null;
            renderControls();
            renderQueue();
        });
        renderControls();
        return state.runningPromise;
    }

    async function loadBatchCompleteness(batchId) {
        const { batch, consultations, sessions, messages } = await readSnapshot(batchId);
        if (!batch) return { batch: null, summary: null };
        return { batch, summary: summarizeCompleteness(batch, consultations, sessions, messages) };
    }



    async function runQueryQueue() {
        if (state.queueRunningPromise) return state.queueRunningPromise;
        if (isBusy()) throw new ExporterError('busy', '当前正在处理任务');
        if (!state.queryQueue.length) throw new ExporterError('empty_queue', '批量队列为空');
        for (const query of state.queryQueue) assertQueueRange(state.queryQueue, query);
        state.queueStopRequested = false;
        state.stopRequested = false;
        state.lastError = '';
        state.queueRunningPromise = (async () => {
            await guardSpace(true);
            const queue = sortQueueQueries(state.queryQueue);
            for (let index = 0; index < queue.length; index += 1) {
                if (state.queueStopRequested) throw new ExporterError('stopped', '队列已停止；已采集数据保留，可继续运行或下载现有结果');
                const item = queue[index];
                if (item.status === 'complete' && !state.modal?.querySelector('[data-role="force-refresh"]')?.checked) {
                    const existing = await loadBatchCompleteness(item.batchId);
                    if (existing.summary?.complete) continue;
                    item.status = 'queued';
                }
                item.status = 'running';
                await persistQueue();
                state.currentPage = PERFORMANCE_PAGES.find(page => page.key === item.pageKey) || state.currentPage;
                state.currentQuery = item;
                state.currentBatchId = item.batchId;
                renderQuery(item);
                renderQueue();
                setStatus(`运行队列 ${index + 1}/${queue.length}：${state.currentPage?.label || item.pageKey}`);
                if (state.queueStopRequested) { item.status = 'queued'; await persistQueue(); throw new ExporterError('stopped', '队列已停止；未启动下一任务，已采集数据保留'); }
                await runExport(false, item);
                if (state.queueStopRequested) { item.status = 'incomplete'; await persistQueue(); throw new ExporterError('stopped', '队列已停止；未启动后续任务，已采集数据保留'); }
                if (state.lastError) {
                    item.status = 'incomplete';
                    await persistQueue().catch(()=>{});
                    throw new ExporterError('queue_paused', state.lastError);
                }
                const { batch, summary } = await loadBatchCompleteness(item.batchId);
                item.status = summary?.complete ? 'complete' : (batch?.status || 'incomplete');
                await persistQueue();
                renderQueue();
                if (item.status !== 'complete') {
                    const summaryReason = summary
                        ? `未处理${summary.unprocessed_count}，失败${summary.failed_count}，消息数量异常${summary.message_mismatch_count}`
                        : '';
                    const underlying = cleanText(batch?.failure_reason).replace(/^[a-z_]+:\s*/i, '') || summaryReason;
                    throw new ExporterError('queue_paused', `${state.currentPage?.label || item.pageKey}未完整完成，队列已停止${underlying ? `：${underlying}` : '，请处理后继续'}`);
                }
            }
            setStatus(`采集完成。第④步可保存到工作台，或下载 ZIP。`);
        })().catch(error => {
            error=storageProblem(error);
            for(const q of state.queryQueue)if(q.status==='running')q.status='incomplete';
            state.lastError = `${error.code || 'error'}: ${error.message}`;
            setStatus(error.message, true);
        }).finally(() => {
            state.queueRunningPromise = null;
            renderControls();
            renderQueue();
        });
        renderControls();
        return state.queueRunningPromise;
    }

    function arrayToCsv(rows, columns) {
        const header = columns.map(column => csvEscape(column.label)).join(',');
        const body = rows.map(row => columns.map(column => csvEscape(typeof column.value === 'function' ? column.value(row) : row[column.value])).join(',')).join('\r\n');
        return `\uFEFF${header}${body ? `\r\n${body}` : ''}`;
    }

    function downloadBlob(filename, blob) {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    }

    function downloadText(filename, content, mimeType) { downloadBlob(filename, new Blob([content], { type: `${mimeType};charset=utf-8` })); }

    async function loadExportData(batchId = state.currentBatchId || state.currentQuery?.batchId) {
        if (!batchId) throw new ExporterError('no_batch', '请先读取当前查询或开始采集');
        const { batch, consultations, sessions, messages } = await readSnapshot(batchId);
        if (!batch) throw new ExporterError('no_batch', '当前查询尚无已保存批次');
        // Fast ASCII comparison for ISO-8601 timestamps and hex-hash IDs (20-40x faster than localeCompare)
        consultations.sort((a, b) => compareAsc(a.start_time, b.start_time) || compareAsc(a.consultation_id, b.consultation_id));
        sessions.sort((a, b) => compareAsc(a.first_message_time, b.first_message_time) || compareAsc(a.chat_key, b.chat_key));
        messages.sort((a, b) => compareAsc(a.timestamp, b.timestamp) || compareAsc(a.global_message_id, b.global_message_id));
        return { batch, consultations, sessions, messages };
    }

    function exportDatePart(batch) {
        return safeFilePart(batch.query_start_date === batch.query_end_date ? batch.query_start_date : `${batch.query_start_date}_to_${batch.query_end_date}`);
    }

    function exportPrefix(batch) {
        return PAGE_ADAPTERS[batch.page_key]?.filePrefix || 'sycm';
    }

    function consultationCsv(consultations) {
        const columns = [
            ['明细记录ID', 'consultation_id'], ['记录类型', 'record_type'], ['来源记录ID', 'source_record_id'], ['聊天键', 'chat_key'], ['商品ID', 'product_id'], ['商品标题', 'product_title'],
            ['商品链接', 'product_url'], ['商品图片', 'product_image_url'], ['买家脱敏名', 'buyer_masked'], ['买家原始昵称', 'buyer_raw'],
            ['买家匿名ID', 'buyer_anonymous'], ['客服账号ID', 'staff_account_id'], ['客服账号', 'staff_account_name'], ['客服显示名', 'staff_display_name'],
            ['咨询状态代码', 'consultation_status_code'], ['咨询状态', 'consultation_status_label'], ['开始时间', 'start_time'], ['结束时间', 'end_time'],
            ['客服先回复', 'reception_seller_first'], ['未回复', 'reception_unreplied'], ['订单ID', 'order_id'], ['父订单ID', 'parent_order_id'],
            ['订单创建时间', 'order_created_time'], ['付款时间', 'order_pay_time'], ['下单金额', 'order_created_amount'], ['实付金额', 'order_paid_amount'], ['支付状态', 'pay_status'],
            ['评价来源', 'evaluation_source'], ['评价分数', 'evaluation_score'], ['服务时间', 'service_time'], ['邀评时间', 'evaluation_send_time'],
            ['售后单ID', 'after_sale_case_id'], ['售后场景', 'after_sale_scene'], ['售后状态', 'after_sale_status'], ['一级原因ID', 'after_sale_reason_id'], ['一级原因', 'after_sale_reason'],
            ['申请退款金额', 'refund_claim_amount'], ['实际退款金额', 'refund_real_amount'], ['卖家责任', 'seller_responsible'], ['退款超时', 'refund_timeout'], ['判责超时', 'judgment_timeout'],
            ['售后处理人', 'refund_processor'], ['操作列表', 'action_list'],
            ['明细校验状态', 'list_record_status'], ['来源出现次数', 'list_occurrence_count'],
            ['采集状态', 'capture_status'], ['失败原因', 'failure_reason']
        ].map(([label, value]) => ({ label, value }));
        return arrayToCsv(consultations, columns);
    }

    function sessionCsv(sessions) {
        const columns = [
            ['聊天键', 'chat_key'], ['咨询日期', 'consultation_date'], ['买家脱敏名', 'buyer_masked'], ['买家原始昵称', 'buyer_raw'],
            ['买家匿名ID', 'buyer_anonymous'], ['客服账号ID', 'staff_account_id'], ['客服账号', 'staff_account_name'], ['客服显示名', 'staff_display_name'],
            ['关联商品数', 'associated_product_count'], ['关联商品ID', row => row.associated_product_ids.join('|')], ['消息数', 'message_count'],
            ['买家消息数', 'buyer_message_count'], ['客服消息数', 'seller_message_count'], ['首条消息时间', 'first_message_time'], ['末条消息时间', 'last_message_time'],
            ['状态', 'status'], ['共享缓存命中', 'cache_hit'], ['重试次数', 'retry_count'], ['失败原因', 'failure_reason']
        ].map(([label, value]) => ({ label, value }));
        return arrayToCsv(sessions, columns);
    }

    function makeManifest({ batch, consultations, sessions, messages }) {
        const summary = summarizeCompleteness(batch, consultations, sessions, messages);
        return {
            app_version: APP_VERSION,
            schema_version: DATA_SCHEMA_VERSION,
            source: batch.source,
            page_key: batch.page_key,
            batch_id: batch.id,
            shop_id: batch.shop_id || '',
            batch_status: batch.status,
            snapshot_at: batch.snapshot_at || '',
            query_start_date: batch.query_start_date,
            query_end_date: batch.query_end_date,
            query_params: batch.query_params,
            started_at: batch.started_at,
            completed_at: batch.completed_at,
            exported_at: new Date().toISOString(),
            raw_message_count: sessions.reduce((sum, session) => sum + Number(session.source_message_count || 0), 0),
            deduplicated_message_count: messages.length,
            shared_cache_hit_count: sessions.filter(session => session.cache_hit).length,
            list_audit: batch.list_audit || null,
            ...summary,
            complete: summary.complete && batch.status === 'complete'
        };
    }

    const TEXT_ENCODER = new TextEncoder();

    function makeExportFiles(data, selectedIndex) {
        const { batch } = data;
        const manifest = makeManifest(data);
        const date = exportDatePart(batch);
        const prefix = exportPrefix(batch);
        const recordPrefix = batch.page_key === 'product' ? 'sycm_product_consultations' : `${prefix}_records`;
        const file = (name, parts, type) => {
            const blob = new Blob(parts, {type});
            return {name, blob, size: blob.size};
        };
        function csv(name, rows, format) {
            const parts = [];
            for (let i = 0; i < rows.length || i === 0; i += 2000) {
                const chunk = format(rows.slice(i, i + 2000));
                parts.push(new Blob([i ? chunk.slice(chunk.indexOf('\r\n')) : chunk]));
            }
            return file(name, parts, 'text/csv;charset=utf-8');
        }
        const factories = [
            () => csv(recordPrefix + '_' + date + '.csv', data.consultations, consultationCsv),
            () => csv(prefix + '_chat_sessions_' + date + '.csv', data.sessions, sessionCsv),
            () => {
                const parts = [];
                for (let i = 0; i < data.messages.length; i += 500) {
                    const lines = data.messages.slice(i, i + 500).map(m => JSON.stringify(m));
                    parts.push(new Blob([lines.join('\n'), '\n']));
                }
                return file(prefix + '_messages_' + date + '.jsonl', parts, 'application/x-ndjson;charset=utf-8');
            },
            () => file(prefix + '_export_manifest_' + date + '.json', [JSON.stringify(manifest, null, 2), '\n'], 'application/json;charset=utf-8')
        ];
        const selected = selectedIndex === undefined ? factories : [factories[selectedIndex]];
        if (selected.some(factory => !factory)) throw new ExporterError('invalid_export', '未知下载文件类型');
        return { manifest, files: selected.map(factory => factory()) };
    }

    // Slice-by-8 CRC32 tables (8KB memory, >300 MB/s throughput in V8, 100% bit-identical to IEEE 802.3 CRC32).
    const CRC_TABLES = (() => {
        const tables = Array.from({ length: 8 }, () => new Uint32Array(256));
        const t0 = tables[0];
        for (let i = 0; i < 256; i += 1) {
            let c = i;
            for (let bit = 0; bit < 8; bit += 1) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0);
            t0[i] = c >>> 0;
        }
        for (let t = 1; t < 8; t += 1) {
            const prev = tables[t - 1];
            const curr = tables[t];
            for (let i = 0; i < 256; i += 1) {
                curr[i] = (prev[i] >>> 8) ^ t0[prev[i] & 0xff];
            }
        }
        return tables;
    })();

    function updateCrc32Bytes(crc, bytes) {
        const t0 = CRC_TABLES[0], t1 = CRC_TABLES[1], t2 = CRC_TABLES[2], t3 = CRC_TABLES[3];
        const t4 = CRC_TABLES[4], t5 = CRC_TABLES[5], t6 = CRC_TABLES[6], t7 = CRC_TABLES[7];
        let i = 0;
        const len = bytes.length;
        const limit = len - 7;
        while (i < limit) {
            const lo = (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) ^ crc;
            const hi = bytes[i + 4] | (bytes[i + 5] << 8) | (bytes[i + 6] << 16) | (bytes[i + 7] << 24);
            crc = t7[lo & 0xff] ^ t6[(lo >>> 8) & 0xff] ^ t5[(lo >>> 16) & 0xff] ^ t4[lo >>> 24]
                ^ t3[hi & 0xff] ^ t2[(hi >>> 8) & 0xff] ^ t1[(hi >>> 16) & 0xff] ^ t0[hi >>> 24];
            i += 8;
        }
        while (i < len) {
            crc = t0[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
            i += 1;
        }
        return crc >>> 0;
    }

    async function computeFileCrc32(file) {
        let crc = 0xffffffff;
        let processedSinceYield = 0;
        const YIELD_INTERVAL_BYTES = 8 * 1024 * 1024;
        if (Array.isArray(file.bytesChunks)) {
            for (const chunk of file.bytesChunks) {
                crc = updateCrc32Bytes(crc, chunk);
                processedSinceYield += chunk.byteLength;
                if (processedSinceYield >= YIELD_INTERVAL_BYTES) {
                    processedSinceYield = 0;
                    await yieldToMain();
                }
            }
            return (crc ^ 0xffffffff) >>> 0;
        }
        // Fallback for callers passing raw { name, blob }
        const reader = file.blob.stream().getReader();
        try {
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                crc = updateCrc32Bytes(crc, value);
                processedSinceYield += value.byteLength;
                if (processedSinceYield >= YIELD_INTERVAL_BYTES) {
                    processedSinceYield = 0;
                    await yieldToMain();
                }
            }
        } finally { reader.releaseLock(); }
        return (crc ^ 0xffffffff) >>> 0;
    }

    async function packEntry(file) {
        const crc = await computeFileCrc32(file);
        const blob = file.blob || new Blob(file.bytesChunks);
        if (blob.size >= 1048576 && typeof CompressionStream === 'function' && typeof Response === 'function') {
            let compressor;
            try { compressor = new CompressionStream('deflate-raw'); }
            catch { /* Older Chrome can still write a STORE entry. */ }
            if (compressor) {
                const packed = await new Response(blob.stream().pipeThrough(compressor)).blob();
                if (packed.size < blob.size) return {name:file.name, size:blob.size, crc, method:8, blob:packed};
            }
        }
        return {name:file.name, size:blob.size, crc, method:0, blob};
    }

    async function buildZip(files) {
        if (files.length > 65535) throw new ExporterError('zip_limit', '文件过多，请按任务分包下载');
        const localParts = [], directory = [];
        let offset = 0;
        const names = new Set();
        for (const file of files) {
            if (names.has(file.name) || file.name.split('/').includes('..') || /^[\\/]/.test(file.name)) throw new ExporterError('zip_name', '压缩包内文件路径重复或无效');
            names.add(file.name);
            const name = TEXT_ENCODER.encode(file.name);
            const fileSize = typeof file.size === 'number' ? file.size : file.blob.size;
            if (name.length > 65535 || fileSize > 0xffffffff || offset + fileSize + name.length + 30 > 0xffffffff) throw new ExporterError('zip_limit', '数据包超过4GB，请按任务分包下载');
            const entry = file.method === undefined ? await packEntry(file) : file;
            const {crc, method, blob} = entry;
            const local = new Uint8Array(30), lv = new DataView(local.buffer);
            lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
            lv.setUint16(8, method, true); lv.setUint16(12, 33, true); lv.setUint32(14, crc, true); lv.setUint32(18, blob.size, true); lv.setUint32(22, fileSize, true); lv.setUint16(26, name.length, true);
            const central = new Uint8Array(46), cv = new DataView(central.buffer);
            cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
            cv.setUint16(10, method, true); cv.setUint16(14, 33, true); cv.setUint32(16, crc, true); cv.setUint32(20, blob.size, true); cv.setUint32(24, fileSize, true); cv.setUint16(28, name.length, true); cv.setUint32(42, offset, true);
            localParts.push(local, name, blob);
            directory.push(central, name);
            offset += 30 + name.length + blob.size;
        }
        const directorySize = directory.reduce((sum, bytes) => sum + bytes.length, 0);
        if (offset + directorySize + 22 > 0xffffffff) throw new ExporterError('zip_limit', '数据包过大，请按任务分包下载');
        const end = new Uint8Array(22), ev = new DataView(end.buffer);
        ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true); ev.setUint32(12, directorySize, true); ev.setUint32(16, offset, true);
        return new Blob([...localParts, ...directory, end], { type: 'application/zip' });
    }

    function packageName(batch, complete) {
        return `${safeFilePart(batch.shop_id || '历史店铺')}_${safeFilePart(batch.page_key)}_${exportDatePart(batch)}_${stableHash(batch.query_signature || batch.id).slice(0, 8)}_${complete ? '完整' : '不完整'}`;
    }

    async function withExport(operation) {
        if (isBusy()) throw new ExporterError('busy', '请等采集结束或停止后再下载，避免导出不同进度的数据');
        state.exportBusy = true;
        renderControls();
        try { await exclusiveTask(operation); }
        finally { state.exportBusy = false; renderControls(); }
    }

    async function exportSingle(index) {
        return withExport(async () => {
            const data = await loadExportData();
            const result = makeExportFiles(data, index);
            const file = result.files[0];
            downloadBlob(`${packageName(data.batch, result.manifest.complete)}_${file.name}`, file.blob);
        });
    }

    async function exportPackage(queue = false, toWorkbench = false, selectedTargets = null) {
        return withExport(async () => {
            if (toWorkbench && (typeof window === 'undefined' || typeof window.__journeySendToWorkbench !== 'function')) {
                throw new ExporterError('workbench_unavailable', '工作台连接尚未就绪，请刷新重试；也可先下载 ZIP 备份。');
            }
            setStatus(toWorkbench ? '正在本机整理数据，准备保存到工作台…' : '正在本地极速打包，数据不会上传…');
            const targets = selectedTargets || (queue ? state.queryQueue : [{ batchId: state.currentBatchId || state.currentQuery?.batchId }]);
            if (!targets.length) throw new ExporterError('no_batch', '没有可导出的任务');
            const files = [], tasks = [], seen = new Set();
            for (const target of targets) {
                if (!target.batchId || seen.has(target.batchId)) continue;
                seen.add(target.batchId);
                let data;
                try { data = await loadExportData(target.batchId); }
                catch (error) {
                    if (error.code !== 'no_batch') throw error;
                    tasks.push({ batch_id: target.batchId, page: target.pageKey, status: 'not_collected', complete: false }); continue;
                }
                const result = makeExportFiles(data);
                const folder = packageName(data.batch, result.manifest.complete);
                setStatus('正在打包第 ' + (tasks.length + 1) + '/' + targets.length + ' 类明细和聊天…');
                for (const file of result.files) {
                    files.push(await packEntry({...file, name:folder + '/' + file.name}));
                }
                tasks.push({ batch_id: data.batch.id, folder, complete: result.manifest.complete, failed_count: result.manifest.failed_count, unprocessed_count: result.manifest.unprocessed_count });
                setStatus(`已整理 ${tasks.length}/${targets.length} 个任务，正在生成本地数据包…`);
            }
            if (!files.length) throw new ExporterError('no_data', '队列尚无已采集数据');
            const complete = tasks.every(task => task.complete);
            const manifestBytes = TEXT_ENCODER.encode(JSON.stringify({ app_version: APP_VERSION, exported_at: new Date().toISOString(), complete, tasks }, null, 2));
            files.push({ name: '数据包清单.json', bytesChunks: [manifestBytes], size: manifestBytes.byteLength, blob: new Blob([manifestBytes]) });
            const expanded = files.reduce((sum, file) => sum + file.size, 0);
            if (toWorkbench && expanded > 1024 * 1024 * 1024) {
                throw new ExporterError('zip_limit', '解压后超过 1 GiB（1024 MiB），请先下载整个队列备份，再按类别或日期分包导入工作台。');
            }
            const blob = await buildZip(files);
            const name = queue ? `绩效队列_${new Date().toISOString().slice(0, 10)}_${complete ? '完整' : '不完整'}` : tasks[0].folder;
            if (toWorkbench) {
                setStatus('数据包已整理，正在保存到本机工作台并打开…');
                await window.__journeySendToWorkbench(blob, `${name}.zip`, (done, total) => {
                    setStatus('正在传到工作台 ' + Math.ceil(done / 1048576) + ' / ' + Math.ceil(total / 1048576) + ' MiB，请保持本页打开…');
                });
                setStatus(complete ? '已传到工作台，请在工作台查看导入结果。' : '已保存现有数据并打开工作台；队列尚未采集完整，请在工作台核对覆盖情况。', !complete);
                return;
            }
            downloadBlob(`${name}.zip`, blob);
            if (expanded > 1024 * 1024 * 1024 || blob.size > 1024 * 1024 * 1024) {
                setStatus('已请求下载完整备份。超过工作台 1 GiB（1024 MiB） 上限，请按类别或日期分包导入。', true);
                return;
            }
            setStatus(complete ? 'ZIP 已生成，浏览器已开始下载；下一步在客服分析工作台导入此 ZIP。' : '已下载不完整数据包；请查看包内清单，未采集或失败任务没有被隐去。', !complete);
        });
    }

    async function diagnosticPayload() {
        let query = state.runningQuery || state.currentQuery;
        const currentPage = PERFORMANCE_PAGES.find(page => page.key === query?.pageKey) || detectCurrentPerformancePage();
        if (!query && SUPPORTED_PAGE_KEYS.has(currentPage.key)) {
            try { query = detectExportQuery(currentPage.key); } catch (_) { /* reported below */ }
        }
        const params = query?.params || {};
        const batch = query?.batchId ? await dbGet('batches', query.batchId).catch(() => null) : null;
        const apiResources = currentApiResources();
        const dataResources = currentDataResources();
        const schemaProbe = SUPPORTED_PAGE_KEYS.has(currentPage.key)
            ? { status: 'not_required' }
            : await probeCurrentPageSchema(currentPage);
        return {
            app_version: APP_VERSION,
            schema_version: DATA_SCHEMA_VERSION,
            generated_at: new Date().toISOString(),
            page: { origin: location.origin, pathname: location.pathname, hash: location.hash },
            performance_page: { key: currentPage.key, label: currentPage.label },
            adapter_status: SUPPORTED_PAGE_KEYS.has(currentPage.key) ? 'supported' : 'diagnostic_only',
            query_detected: Boolean(query),
            query: query ? {
                start_date: query.startDate,
                end_date: query.endDate,
                parameter_names: Object.keys(params).sort(),
                has_account_filter: Boolean(params.accountId),
                has_item_filter: Boolean(params.itemId),
                has_buyer_filter: Boolean(params.buyerNick),
                has_status_filter: Boolean(params.cstStatus),
                date_type: params.dateType || '',
                date_range: params.dateRange || ''
            } : null,
            capabilities: {
                indexed_db: typeof indexedDB !== 'undefined',
                fetch: typeof fetch === 'function',
                performance_resources: typeof performance?.getEntriesByType === 'function'
            },
            recent_same_origin_api_resources: apiResources,
            recent_fetch_xhr_resources: dataResources,
            observed_page_requests: state.observedRequests.slice(-100),
            schema_probe: schemaProbe,
            list_checkpoint: batch?.list_checkpoint_meta ? { saved_pages: batch.list_checkpoint_meta.page_count, expected_count: batch.list_checkpoint_meta.expectedCount } : null,
            list_audit: batch?.list_audit || null,
            phase: state.phase,
            last_error: state.lastError
        };
    }

    async function downloadDiagnostic() {
        setStatus('正在只读获取脱敏字段结构…');
        const payload = await diagnosticPayload();
        downloadText(`sycm_${safeFilePart(payload.performance_page.key)}_diagnostic_${Date.now()}.json`, `${JSON.stringify(payload, null, 2)}\n`, 'application/json');
        setStatus(payload.schema_probe?.status === 'ok'
            ? '增强诊断已下载，不包含聊天正文或身份字段值。'
            : `诊断已下载；字段探测状态：${payload.schema_probe?.status || 'unknown'}。`);
    }


    function panelHtml() {
        return `<div class="sycm-exporter-card" role="region" aria-label="绩效聊天导出">
  <div class="sycm-exporter-header" title="拖动标题移动，双击复位">
    <div><span class="sycm-exporter-brand">运营之旅 · 客服洞察　v0.14.2</span><strong>绩效聊天导出</strong></div>
    <button data-action="help" aria-expanded="false" aria-controls="journey-how">使用方法</button>
    <button data-action="fold" aria-label="收起面板" title="收起面板" aria-expanded="true">−</button>
    <button data-action="close" aria-label="关闭面板">×</button>
  </div>
  <div id="journey-how" hidden>
    <strong>第一次用，先试一个类别就行</strong>
    <p>拖动标题可以挪开窗口，双击标题复位。点「−」收起，采集继续。</p>
    <ol>
      <li>在生意参谋选日期和「接待明细」，等列表刷新，点「读取当前查询」。</li>
      <li>点「加入当前类别」。想采多类，就在网页上换明细标签，每次等列表刷新后再加入。日期保持一致。</li>
      <li>选好后点「运行队列」，等所选类别都显示「已完成」。采集时保持此页打开。</li>
      <li>在工作台看数据，或下载整个队列 ZIP 交给「客服聊天记录分析」Skill 生成报告。</li>
    </ol>
    <p>换月份时按提示切换队列，原日期的进度会保留。切回原日期再读取，就能找回。</p>
  </div>
  <ol class="sycm-exporter-steps" aria-label="导出步骤">
    <li><button data-step="1"><b>1</b>读取范围</button></li>
    <li><button data-step="2"><b>2</b>加入类别</button></li>
    <li><button data-step="3"><b>3</b>运行采集</button></li>
    <li><button data-step="4"><b>4</b>保存下载</button></li>
  </ol>
  <section class="sycm-exporter-section" data-section="1">
    <div class="sycm-exporter-title"><h3>① 读取范围</h3><button data-action="detect">读取当前查询</button></div>
    <div class="sycm-exporter-query">先在生意参谋选择日期和明细，等列表刷新后读取。</div>
    <p class="journey-step-feedback" data-feedback="detect" role="status" hidden></p>
  </section>
  <section class="sycm-exporter-section" data-section="2">
    <div class="sycm-exporter-title"><h3>② 加入类别 <small data-count></small></h3><button data-action="queue-add">加入当前类别</button></div>
    <div data-range-notice hidden>
      <strong data-range-title></strong>
      <p data-range-info></p>
      <div class="journey-choices"><button class="primary" data-action="switch-range"></button><button data-action="old-zip">下载旧队列 ZIP</button></div>
      <p data-feedback="switch" role="status" hidden></p>
    </div>
    <p class="journey-step-feedback" data-feedback="queue-add" role="status" hidden></p>
    <p class="sycm-exporter-note" data-add-tip></p>
    <div class="sycm-exporter-coverage" aria-label="当前日期范围的六类队列状态"></div>
    <details class="sycm-exporter-queue-details"><summary>查看队列与范围</summary><div class="sycm-exporter-queue-items"></div><button data-action="queue-clear">清空队列（保留历史数据）</button><p data-parked class="sycm-exporter-note" hidden></p></details>
  </section>
  <details class="journey-storage">
    <summary>存储管理 · 备份与清理历史</summary>
    <p data-space role="status"></p>
    <p>按店铺和日期清理已完成的采集。当前队列和未完成任务受保护。请先确认 ZIP 已保存，删除后不能撤销。</p>
    <select data-old aria-label="选择要清理的采集历史"></select>
    <div class="sycm-exporter-actions"><button data-action="space-check">刷新占用</button><button data-action="old-backup">备份所选</button><button data-action="old-remove">清理所选</button></div>
    <p data-space-note role="status"></p>
    <button data-action="space-cache">仅清共享聊天缓存</button>
    <p>清缓存保留历史和续采记录。工作台副本请在「数据管理」中单独清理。</p>
  </details>
  <section class="sycm-exporter-section" data-section="3">
    <div class="sycm-exporter-title"><h3>③ 运行采集</h3><button data-action="queue-run">运行队列</button></div>
    <div class="sycm-exporter-queue">加入至少一个类别后，就能运行队列。</div>
    <div class="sycm-exporter-summary"></div>
    <div class="sycm-exporter-status" role="status" aria-live="polite" hidden></div>
    <div class="sycm-exporter-actions"><button data-action="start">仅采当前类别</button><button data-action="pause">暂停</button><button data-action="stop">停止</button></div>
  </section>
  <section class="sycm-exporter-section" data-section="4">
    <h3>④ 保存或下载</h3>
    <p data-export-tip class="sycm-exporter-note"></p>
    <div class="journey-exports"><button data-action="workbench-save">保存到工作台并打开</button><button data-action="queue-package">下载整个队列 ZIP 备份</button></div>
    <p data-feedback="export" role="status" class="journey-step-feedback" hidden></p>
    <p class="sycm-exporter-note">看统计选工作台。要生成 AI 报告，把 ZIP 交给「客服聊天记录分析」Skill。ZIP 含聊天原文，请勿公开分享。</p>
  </section>
  <details class="sycm-exporter-advanced"><summary>更多操作 · 单类下载 / 历史 / 故障处理</summary><div class="sycm-exporter-actions downloads"><button data-action="package">下载当前类别 ZIP</button><button data-action="retry">重试失败</button><button data-action="diagnostic">下载诊断</button></div><label class="sycm-exporter-note"><input type="checkbox" data-role="force-refresh"> 强制重新同步（忽略本机缓存）</label><h3>本机历史任务</h3><div class="sycm-exporter-history"><select data-role="history" aria-label="历史任务"><option value="">请选择已采集任务</option></select><button data-action="history-load">查看</button><button data-action="history-refresh">刷新</button></div><details><summary>单文件下载</summary><div class="sycm-exporter-actions downloads"><button data-action="consultations">商品咨询 CSV</button><button data-action="sessions">聊天会话 CSV</button><button data-action="messages">消息 JSONL</button><button data-action="manifest">完整性 JSON</button></div></details></details>
  <p class="sycm-exporter-note sycm-exporter-footer">仅保存在本机。刷新后可继续采集。遇到登录或验证提示，请先在生意参谋处理。</p>
</div>`;
    }

    function addStyles() {
        if (document.getElementById('sycm-product-chat-exporter-style')) return;
        const style = document.createElement('style');
        style.id = 'sycm-product-chat-exporter-style';
        style.textContent = `#sycm-product-chat-exporter-launch {
  position:fixed;right:24px;bottom:92px;z-index:999999;padding:11px 17px;color:#fff;
  background:#425cf0;border:0;border-radius:9px;box-shadow:0 4px 14px #171d291a;
  font:13px Arial,"Microsoft YaHei",sans-serif;cursor:pointer
}
#sycm-product-chat-exporter-modal {
  --ink:#12233f;--sub:#536782;--blue:#344fce;--line:#e4eaf4;--pale:#f4f7fd;
  position:fixed;right:20px;top:18px;bottom:18px;z-index:1000000;
  width:462px;max-width:calc(100vw - 32px);color:var(--ink);text-align:left;
  font:13px/1.6 Arial,"Microsoft YaHei UI","Microsoft YaHei",sans-serif;font-variant-numeric:tabular-nums;
  & * {box-sizing:border-box;letter-spacing:normal}
  & [hidden]{display:none!important}
  & p,& h3,& ol{margin:0;padding:0}
  & h3 {font:600 14px/1.6 Arial,"Microsoft YaHei",sans-serif;color:var(--ink)}
  & small {font:12px Arial,"Microsoft YaHei",sans-serif;color:var(--sub)}
  & button,& select{font:500 13px/1.45 Arial,"Microsoft YaHei",sans-serif;color:var(--blue);border:1px solid #dce3f6;
    background:var(--pale);border-radius:8px;padding:7px 11px;cursor:pointer;min-height:34px;min-width:0;white-space:normal}
  & button.primary {background:#425cf0;border-color:#425cf0;color:white}
  & button:hover:enabled{border-color:var(--blue);filter:brightness(.97)}
  & button:disabled,& select:disabled {color:#828da1;cursor:not-allowed;background:#f6f7fa;border-color:#e9edf5;filter:none}
  & :is(button,summary,select):focus-visible{outline:2px solid #4b63ff;outline-offset:2px}
  & .sycm-exporter-card {background:white;border:1px solid #dfe6f5;border-radius:12px;box-shadow:0 10px 38px #13213f21;height:100%;
    overflow:auto;overscroll-behavior:contain;padding:0 20px 18px;overflow-wrap:anywhere;scroll-padding-top:86px}
  & .sycm-exporter-header{position:sticky;top:0;z-index:2;background:white;padding:14px 0 12px;display:flex;align-items:center;gap:8px}
  & .sycm-exporter-header>div{flex:1}
  & .sycm-exporter-brand{color:var(--sub);font-size:11px;display:block}
  & .sycm-exporter-header strong{font-size:20px;line-height:1.45;display:block;color:var(--ink)}
  & [data-action=help]{font-size:12px;padding:5px 10px;min-height:30px}
  & [data-action=close]{border:0;background:transparent;color:#667590;padding:0 5px;font-size:23px}
  & #journey-how {padding:12px 14px;background:var(--pale);border-radius:8px;margin-bottom:12px}
  & #journey-how ol {list-style:decimal;padding-left:20px}
  & #journey-how li {display:list-item;margin:6px 0}
  & #journey-how p {font-size:12px;color:var(--sub)}
  & .sycm-exporter-steps {display:grid;grid-template-columns:repeat(4,1fr);gap:3px;list-style:none;padding-bottom:10px}
  & .sycm-exporter-steps button {background:none;border:0;color:var(--sub);font-size:12px;display:flex;width:100%;align-items:center;justify-content:center;gap:5px;padding:4px 0}
  & .sycm-exporter-steps b {border-radius:50%;color:var(--sub);background:#eef1f8;font:bold 11px/20px Arial;width:20px;height:20px}
  & .sycm-exporter-steps [aria-current] {background:#eef3ff;color:var(--blue);font-weight:bold;box-shadow:inset 0 -2px #425cf0}
  & .sycm-exporter-steps [aria-current] b {background:#425cf0;color:white}
  & .sycm-exporter-section,& .sycm-exporter-advanced {border-top:1px solid var(--line);padding:14px 0}
  & .sycm-exporter-title {display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
  & .sycm-exporter-query {background:#f6f8fc;border-radius:7px;padding:9px 11px;color:#334057;font-size:13px}
  & .sycm-exporter-note,& .sycm-exporter-summary,& .sycm-exporter-queue-items{color:var(--sub);font-size:12px}
  & .journey-step-feedback {margin-top:8px;padding:7px 10px;background:#eaf8f3;color:#076148;border-radius:6px}
  & [data-state=error],& .sycm-exporter-status.error{background:#fff2ed;color:#a03318}
  & [data-range-notice] {background:#fff8ee;color:#714212;border:1px solid #f2d6a8;border-radius:9px;padding:12px;font-size:12px}
  & [data-range-title]{font-size:14px;display:block;color:#85460a;margin-bottom:4px}
  & .journey-choices {display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
  & [data-action=old-zip]{background:white}
  & [data-feedback=switch]{margin-top:8px}
  & .sycm-exporter-coverage {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;margin-top:9px}
  & .sycm-exporter-coverage-item{border:1px solid #e6ebf4;border-radius:6px;padding:6px 4px;display:flex;align-items:center;justify-content:center;gap:7px;background:#f7f8fc;font-weight:600}
  & .sycm-exporter-coverage-item small {font-size:11px}
  & .sycm-exporter-coverage-item.queued,& .sycm-exporter-coverage-item.running {color:#344cc2;border-color:#dbe1ff;background:#eff3ff}
  & .sycm-exporter-coverage-item.complete{color:#08654e;border-color:#c3e6da;background:#eefaf5}
  & .sycm-exporter-coverage-item.incomplete{color:#884309;background:#fff6e9;border-color:#f3daba}
  & .sycm-exporter-coverage-item:not(.missing) small{color:inherit;font-weight:600}
  & .sycm-exporter-coverage-item.complete small:before{content:"✓ "}
  & details{margin-top:9px}
  & summary{color:var(--sub);font-size:12px;cursor:pointer}
  & summary:hover{color:var(--blue)}
  & .sycm-exporter-queue-item{padding:6px 0;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:6px}
  & .sycm-exporter-queue-item button{padding:2px 5px;min-height:26px;flex:none;font-size:12px;background:white}
  & [data-action=queue-clear]{margin:9px 0;color:#813e2d;font-size:12px}
  & .sycm-exporter-queue{color:#3f5177;font-size:13px}
  & .sycm-exporter-summary:not(:empty){margin:6px 0}
  & .sycm-exporter-status {padding:8px 10px;background:#f0f4ff;color:var(--blue);font-size:12px;border-radius:7px;margin-top:8px}
  & .sycm-exporter-actions,& .journey-exports {display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;margin-top:9px}
  & .sycm-exporter-actions button,& .journey-exports button{padding:7px 4px}
  & .sycm-exporter-actions.downloads,& .journey-exports{grid-template-columns:repeat(2,minmax(0,1fr))}
  & .journey-exports{margin:9px 0}
  & [data-export-tip],& [data-feedback=export]{margin:6px 0}
  & .sycm-exporter-advanced label{display:block;margin-top:10px}
  & .sycm-exporter-advanced h3{margin:12px 0 6px}
  & .sycm-exporter-history{display:flex;gap:6px}
  & .sycm-exporter-history select{flex:1;width:0}
  & .sycm-exporter-footer{border-top:1px solid var(--line);padding-top:10px}
}
@media(max-width:520px){
  #sycm-product-chat-exporter-modal{inset:8px;max-width:calc(100vw - 16px);width:auto;
    & .sycm-exporter-card{padding:0 13px 12px}
    & .sycm-exporter-header strong{font-size:18px}
    & .sycm-exporter-steps button{gap:3px;font-size:11px}
    & .sycm-exporter-coverage-item{gap:4px;font-size:12px}
  }
}
@media(max-width:385px){
  #sycm-product-chat-exporter-modal .sycm-exporter-steps,#sycm-product-chat-exporter-modal .sycm-exporter-coverage{grid-template-columns:repeat(2,minmax(0,1fr))}
  #sycm-product-chat-exporter-modal .journey-exports{grid-template-columns:1fr}
}
#sycm-product-chat-exporter-modal {
  width:min(462px,calc(100vw - 16px));right:12px;top:12px;bottom:auto;max-width:calc(100vw - 16px);
  & .sycm-exporter-card{height:auto;max-height:min(900px,calc(100dvh - 24px))}
  & .sycm-exporter-header{cursor:grab;user-select:none;touch-action:none}
  & .sycm-exporter-header:active{cursor:grabbing}
  & .sycm-exporter-header strong:before{content:"⠿";font-size:17px;color:#8492aa;margin-right:6px}
  & [data-action=fold]{font-size:19px;padding:0;width:30px;min-height:30px}
  &.folded{width:min(240px,calc(100vw - 16px))}
  &.folded .sycm-exporter-card{padding:0 12px}
  &.folded .sycm-exporter-card>:not(.sycm-exporter-header),&.folded .sycm-exporter-brand,&.folded [data-action=help]{display:none}
  &.folded .sycm-exporter-header{padding:8px 0}
  &.folded .sycm-exporter-header strong{font-size:0}
  &.folded .sycm-exporter-header strong:after{content:attr(data-compact);font-size:14px}
  &.folded .sycm-exporter-header strong:before{font-size:15px}
}
@media(max-width:520px){#sycm-product-chat-exporter-modal{left:auto;right:8px;top:8px}}

.sycm-exporter-card .journey-storage{padding:10px 0;font-size:12px;line-height:1.6;color:#4e5f78}
.sycm-exporter-card .journey-storage summary{cursor:pointer;color:#3651c9;font-weight:600}
.sycm-exporter-card .journey-storage p{margin:6px 0}
.sycm-exporter-card .journey-storage select{width:100%;max-width:100%;height:34px;border:1px solid #d2dcfa;border-radius:6px;background:white;color:#1d3153}
.sycm-exporter-card .journey-storage [data-space-note],.sycm-exporter-card button[data-action="old-remove"]{color:#a03721}`;
        document.head.appendChild(style);
    }

    function stepFeedback(action, message, error = false) {
        const banner = ui('[data-feedback="' + action + '"]');
        if (!banner) return;
        banner.textContent = message;
        banner.dataset.state = error ? 'error' : 'success';
        banner.hidden = !message;
    }

    function setStatus(message, error) {
        if(error)message=storageProblem(Error(message)).message;
        if (exportFeedback) return stepFeedback(exportFeedback,message,error);
        const element = ui('.sycm-exporter-status');
        if (!element) return;
        element.hidden = !message;
        element.textContent = message;
        element.classList.toggle('error', Boolean(error));
    }

    function assertQueueRange(queue, query) {
        if (queue.some(item => item.startDate !== query.startDate || item.endDate !== query.endDate)) throw new ExporterError('queue_range_mismatch', '日期不一致，请重新读取并选择要采集的日期。');
        if (queue.some(item => item.shopId && query.shopId && item.shopId !== query.shopId)) throw new ExporterError('queue_shop_mismatch', '队列已有其他店铺任务，请先下载并清空旧队列。');
    }

    function queueCoverage(queries) {
        return PERFORMANCE_PAGES.map(page => {
            const items = queries.filter(item => item.pageKey === page.key);
            const complete = items.length > 0 && items.every(item => item.status === 'complete');
            const running = items.some(item => item.status === 'running');
            const incomplete = items.some(item => ['incomplete', 'paused', 'stopped', 'failed'].includes(item.status));
            return { key: page.key, label: page.label.replace(/明细$/, ''), count: items.length,
                status: running ? 'running' : complete ? 'complete' : incomplete ? 'incomplete' : items.length ? 'queued' : 'missing',
                text: running ? '采集中' : complete ? '已完成' : incomplete ? '待续传' : items.length ? '已加入' : '未加入' };
        });
    }

    // Panel-only state. Persist date groups in the same transaction as the active queue.
    const rangeKey = q => q ? q.startDate + '/' + q.endDate : '';
    const rangeText = q => !q ? '' : q.startDate === q.endDate ? q.startDate : q.startDate + ' 至 ' + q.endDate;
    const pageName = q => PERFORMANCE_PAGES.find(p => p.key === q?.pageKey)?.label || '当前类别';
    const ui = selector => state.modal?.querySelector(selector);
    const actionButton = key => ui('[data-action="' + key + '"]');
    const groups = new Map();
    let revision = 0, watching = 0, inHistory = false, singleResult = false;
    let exportFeedback = '', changing = false;
    const sameQuery = (a, b) => Boolean(a && b && a.signature && a.signature === b.signature &&
        (!a.shopId || !b.shopId || a.shopId === b.shopId));

    async function persistQueue(queue = state.queryQueue, parked = groups) {
        const record = { id: 'queue', queries: queue.map(savedQuery), version: revision + 1,
            ranges: Array.from(parked.values(), items => items.map(savedQuery)) };
        const db = await openDb();
        await new Promise((resolve, reject) => {
            const tx = db.transaction('settings', 'readwrite');
            const store = tx.objectStore('settings');
            let reason;
            const request = store.get('queue');
            request.onsuccess = () => {
                if ((request.result?.version || 0) !== revision) {
                    reason = '其他标签页已更新队列。请刷新本页再操作，避免覆盖其他队列。';
                    tx.abort();
                    return;
                }
                store.put(record);
            };
            tx.oncomplete = resolve;
            tx.onabort = () => reject(reason?Error(reason):storageProblem(tx.error||Error('队列保存失败，请检查本机空间后重试。')));
        });
        revision = record.version;
    }

    async function restoreQueue() {
        if (state.restoring) return;
        state.restoring = true;
        renderControls();
        try {
            const saved = await dbGet('settings', 'queue');
            const valid = items => (items || []).filter(q => PAGE_ADAPTERS[q.pageKey]?.path === q.path && q.path).map(savedQuery);
            revision = saved?.version || 0;
            groups.clear();
            for (const entries of saved?.ranges || []) {
                const items = valid(entries);
                if (items.length) groups.set(rangeKey(items[0]), items);
            }
            state.queryQueue = valid(saved?.queries);
            state.restored = true;
        } finally { state.restoring = false; renderQueue(); renderControls(); }
    }

    async function commitQueue(queue, parked = new Map(groups)) {
        if (isBusy()) throw Error('请等当前操作结束。');
        changing = true;
        renderControls();
        try {
            await persistQueue(queue, parked);
            state.queryQueue = queue;
            groups.clear();
            parked.forEach((items, key) => groups.set(key, items));
            singleResult = false;
            const task = queue.find(i=>sameQuery(i,state.currentQuery) && i.shopId);
            state.currentBatchId = task?.batchId || '';
            clearHints();
        } finally {
            changing = false;
            renderQueue();
            renderControls();
        }
    }

    function clearHints() {
        for (const name of ['detect', 'queue-add', 'export', 'switch']) stepFeedback(name, '');
        setStatus('');
    }

    async function addCurrentQueryToQueue(switching = false) {
        const previous = state.currentQuery;
        const live = readCurrentContext();
        if (!live) return;
        if (previous && !sameQuery(live, previous) && !queueRangeMismatch()) {
            stepFeedback('detect', '网页上的查询已改变，请核对上方日期和类别后再操作。');
            return;
        }
        const mismatch = queueRangeMismatch();
        if (mismatch && !switching) return;
        if (switching && (!mismatch || !sameQuery(live,previous))) return;
        const parked = new Map(groups);
        let queue = [...state.queryQueue];
        if (switching) {
            if (queue.length) parked.set(rangeKey(queue[0]), queue);
            const saved = parked.get(rangeKey(live));
            parked.delete(rangeKey(live));
            if (saved) {
                await commitQueue(saved, parked);
                stepFeedback('queue-add', '已恢复该日期的队列。请核对类别后继续。');
                return;
            }
            queue = [];
        }
        assertQueueRange(queue, live);
        if (queue.some(q => sameQuery(q, live))) {
            stepFeedback('queue-add', pageName(live) + '已在队列中，原进度已保留。');
            return;
        }
        // Workbench accepts exactly one task for each category within a ZIP.
        if (queue.some(q => q.pageKey === live.pageKey)) {
            if (!window.confirm(pageName(live) + '已加入，但筛选条件不同。用当前筛选替换吗？已采集的历史数据会保留。')) return;
            queue = queue.filter(q => q.pageKey !== live.pageKey);
        }
        queue.push({ ...live, status: 'queued' });
        await commitQueue(queue, parked);
        stepFeedback('queue-add', '✓ 已加入' + pageName(live) + (queue.length === 6 ? '，六类已选齐。' : '。'));
    }

    function queueRangeMismatch() {
        const current = state.currentQuery;
        if (!current || inHistory) return false;
        return state.queryQueue.some(q => rangeKey(q) !== rangeKey(current)) ||
            (!state.queryQueue.length && groups.has(rangeKey(current)));
    }

    function renderQueue() {
        if (!state.modal) return;
        const q = state.currentQuery, items = state.queryQueue, old = items[0];
        const done = items.filter(item => item.status === 'complete').length;
        const mismatch = queueRangeMismatch();
        const coverage = queueCoverage(mismatch ? [] : items);
        const count = coverage.filter(item => item.count).length;
        const running = items.find(item => item.status === 'running');
        const ready = items.length && done === items.length;
        const notice = ui('[data-range-notice]');
        notice.hidden = !mismatch;
        if (mismatch) {
            const saved = groups.get(rangeKey(q));
            ui('[data-range-title]').textContent = saved ? '这段日期有保存的队列' : '你换了日期，要采集新范围吗？';
            ui('[data-range-info]').textContent = (old ? '原队列 ' + rangeText(old) + '，已完成 ' + done + '/' + items.length + ' 项。切换后原进度会保留。' : '') +
                (saved ? ' 这段日期已有 ' + saved.length + ' 个查询。' : ' 切回原日期再读取即可找回。');
            actionButton('switch-range').textContent = saved ? '恢复这段日期的队列' : '新建队列并加入' + pageName(q).replace(/明细$/, '');
            actionButton('old-zip').hidden = !items.some(i => i.status !== 'queued');
            stepFeedback('queue-add','');
            stepFeedback('detect','');
        }
        ui('[data-count]').textContent = mismatch ? '' : '已选 ' + count + '/6';
        const tip = ui('[data-add-tip]');
        tip.hidden = mismatch;
        tip.textContent = inHistory ? '当前查看的是历史任务。要继续采集，请点「读取当前查询」。' :
            ready && items.some(i=>sameQuery(q,i)) ? '已选类别都采完了。可以继续加其他类别，或直接去第④步保存。' : count === 6 ? '已选齐六类，可以运行队列。' : count
            ? '继续添加，切换网页上的明细，等列表刷新后再加入。选好了就点「运行队列」。'
            : '可以只采一类。想采多类，就在网页上换明细，等列表刷新后再加入。';
        const grid = ui('.sycm-exporter-coverage');
        grid.hidden = mismatch;
        grid.replaceChildren();
        for (const item of coverage) {
            const cell = document.createElement('div');
            cell.className = 'sycm-exporter-coverage-item ' + item.status;
            const label = document.createElement('span');
            label.textContent = item.label;
            const status = document.createElement('small');
            status.textContent = item.text + (item.count > 1 ? ' ×' + item.count : '');
            cell.append(label, status);
            grid.appendChild(cell);
        }
        const info = ui('.sycm-exporter-queue');
        info.textContent = mismatch ? '切换队列后可采集新日期。' : items.length ?
            rangeText(old) + ' · 完成 ' + done + '/' + items.length + ' 项' + (running ? ' · 正在采集' + pageName(running) : '') :
            '加入至少一个类别后，就能运行队列。';
        const list = ui('.sycm-exporter-queue-items');
        list.replaceChildren();
        ui('.sycm-exporter-queue-details').hidden = !items.length && !groups.size;
        ui('.sycm-exporter-queue-details summary').textContent = mismatch ? '查看原队列与已存日期' : '查看队列与范围';
        for (const item of items) {
            const row = document.createElement('div');
            row.className = 'sycm-exporter-queue-item';
            const label = document.createElement('span');
            label.textContent = pageName(item) + ' · ' + rangeText(item) +
                (item.params?.accountId ? ' · 有客服筛选' : '') + (item.params?.itemId ? ' · 有商品筛选' : '') +
                (item.shopId ? ' · 店铺 ' + item.shopId : '') + ' · ' + queueCoverage([item]).find(i => i.key === item.pageKey).text;
            const remove = document.createElement('button');
            remove.textContent = '移除';
            remove.setAttribute('aria-label', '移除' + pageName(item));
            remove.disabled = isBusy() || mismatch;
            remove.onclick = async () => {
                if (isBusy() || !state.queryQueue.includes(item)) return;
                try {
                    await commitQueue(state.queryQueue.filter(x => x !== item));
                    stepFeedback('queue-add', '已移除' + pageName(item) + '，历史数据保留。');
                } catch (e) { stepFeedback('queue-add', e.message, true); }
            };
            row.append(label,remove);
            list.appendChild(row);
        }
        const saved = ui('[data-parked]');
        saved.hidden = !groups.size;
        saved.textContent = '已保留的队列（回到对应日期后读取即可恢复）' + Array.from(groups.values(),g => rangeText(g[0])).join('、');
        ui('[data-export-tip]').textContent = singleResult ? '以下操作仅针对已打开的' + pageName(q) + '。' :
            mismatch ? '以下两个按钮仅导出原队列 ' + rangeText(old) : ready ? '已完成 ' + done + ' 项，按用途选择一种方式即可。' :
            items.length ? '队列尚未完成。提前导出只会包含已经采集的数据。' : '完成采集后再保存或下载。';
        ui('[data-export-tip]').hidden = !singleResult && mismatch && !old;
        renderControls();
    }

    function panelProgress(collecting,ready,items) {
        const head=ui('.sycm-exporter-header strong');
        const label=collecting ? '采集中 ' + items.filter(i=>i.status==='complete').length + '/' + items.length :
            ready && !queueRangeMismatch() ? '采集完成' : '绩效聊天导出';
        head.dataset.compact = collecting && !state.queueRunningPromise ? '正在采集' : label;
    }

    function renderControls() {
        if (!state.modal) return;
        const running = isBusy(), q = state.currentQuery, items = state.queryQueue;
        const mismatch = queueRangeMismatch();
        const included = items.some(item => sameQuery(item,q));
        const ready = items.length && items.every(i => i.status === 'complete');
        const collecting = state.runningPromise || state.queueRunningPromise;
        const hasResult = singleResult || items.some(i => i.status !== 'queued');
        const current = collecting ? 3 : singleResult ? 4 : !q && !ready ? 1 :
            mismatch || (q && !included && !items.some(i => i.pageKey === q.pageKey)) ? 2 : ready ? 4 : 3;
        for (const tab of state.modal.querySelectorAll('[data-step]')) {
            if (Number(tab.dataset.step) === current) tab.setAttribute('aria-current','step');
            else tab.removeAttribute('aria-current');
        }
        for (const button of state.modal.querySelectorAll('button[data-action]')) {
            if (!['help','fold'].includes(button.dataset.action)) button.disabled = running;
        }
        for (const button of state.modal.querySelectorAll('.sycm-exporter-queue-item button')) button.disabled = running || mismatch;
        const set = (name,disabled,text,primary=false) => {
            const button = actionButton(name);
            button.disabled = Boolean(disabled);
            if (text) button.textContent = text;
            button.classList.toggle('primary',primary);
        };
        panelProgress(collecting,ready,items);
        set('detect',running,'读取当前查询',current===1);
        set('switch-range',running || !mismatch,null,true);
        actionButton('queue-add').hidden = mismatch;
        set('queue-add',running || !q || mismatch || inHistory, included ? '已加入当前类别' : '加入当前类别',current===2 && !mismatch);
        const force = ui('[data-role="force-refresh"]');
        const resume = items.some(i => ['incomplete','paused','stopped','failed'].includes(i.status));
        const duplicate = new Set(items.map(i=>i.pageKey)).size < items.length;
        set('queue-run',!q || !items.length || running || mismatch || inHistory || duplicate || (ready && !force.checked),
            mismatch ? '运行队列' : ready && !force.checked ? '已完成' : resume ? '继续运行队列' : '运行队列',current===3);
        if (duplicate && !mismatch) ui('.sycm-exporter-queue').textContent = '同一类别有多个筛选，请展开队列，每类只保留一项。';
        set('start',!q || mismatch || (running && !state.pauseRequested),state.pauseRequested && collecting ? '继续采集' : '仅采当前类别');
        set('pause',!state.runningPromise || state.pauseRequested);
        set('stop',!collecting || state.stopRequested);
        set('retry',running || !q || mismatch || !state.currentBatchId);
        actionButton('queue-clear').hidden = mismatch || !items.length;
        set('queue-clear',running || !items.length || mismatch);
        const cannotSave = running || !state.queryQueue.length && !singleResult || !hasResult;
        set('workbench-save',cannotSave || (!singleResult && duplicate),
            singleResult ? '保存当前类别到工作台' : mismatch ? '保存旧队列到工作台' : '保存到工作台并打开',current===4);
        set('queue-package',cannotSave,singleResult ? '下载当前类别 ZIP' : mismatch ? '下载旧队列 ZIP 备份' : '下载整个队列 ZIP 备份');
        ui('[data-role="history"]').disabled = running;
        set('history-load',running || !ui('[data-role="history"]').value);
        for(const name of ['package','consultations','sessions','messages','manifest']) set(name,running || !state.currentBatchId);
        force.disabled = running;
        ui('[data-old]').disabled=running;
        const blocked=running||!cleanupSelection()||cleanupSelection().items.some(b=>protectedBatch(b.id));
        set('old-backup',blocked);set('old-remove',blocked);
    }

    function readCurrentContext() {
        if (isBusy()) throw Error('请等当前操作结束。');
        clearHints();
        inHistory = false;
        singleResult = false;
        const page = detectCurrentPerformancePage();
        state.currentPage = page;
        state.currentQuery = null;
        state.currentBatchId = '';
        ui('.sycm-exporter-summary').textContent = '';
        try {
            if (!SUPPORTED_PAGE_KEYS.has(page.key)) throw Error('请先在生意参谋打开「服务 → 绩效明细」，选一个明细标签。');
            const q = detectExportQuery(page.key);
            state.currentQuery = q;
            const task = state.queryQueue.find(i=>sameQuery(i,q) && i.shopId);
            state.currentBatchId = task?.batchId || '';
            renderQuery(q);
            return q;
        } catch (e) {
            ui('.sycm-exporter-query').textContent = '暂未读取到当前范围';
            stepFeedback('detect', e.code === 'query_not_found' ?
                '请先在网页选择日期和' + page.label + '，等列表刷新后点「读取当前查询」。' : e.message,true);
            return null;
        } finally { renderQueue(); }
    }

    function onListResponse(record) {
        if (!state.modal || isBusy() || inHistory || record.http_status !== 200 ||
            !Object.values(PAGE_ADAPTERS).some(a => a.path === record.pathname)) return;
        clearTimeout(watching);
        watching = setTimeout(() => {
            if (!state.modal || isBusy() || inHistory) return;
            const page = detectCurrentPerformancePage();
            if (PAGE_ADAPTERS[page.key]?.path !== record.pathname) return;
            const latest = [...state.observedRequests].reverse().find(r=>r.pathname===record.pathname);
            if (latest !== record) return;
            try {
                const next = queryFromUrl(page.key, record._rawUrl);
                if (!sameQuery(next,state.currentQuery)) readCurrentContext();
            } catch (_) { readCurrentContext(); }
        }, 120);
    }

    function attachActions() {
        const action = (name, handler, feedback = '') => {
            actionButton(name).onclick = async () => {
                try { await handler(); }
                catch (e) { e=storageProblem(e);
                    if(['old-remove','space-cache','old-backup','space-check'].includes(name))ui('[data-space-note]').textContent=e.message;
                    if (feedback) stepFeedback(feedback,e.message,true); else setStatus(e.message,true); }
                finally { renderControls(); }
            };
        };
        const panel = state.modal;
        const header = ui('.sycm-exporter-header');
        const card = ui('.sycm-exporter-card');
        const key = 'journey-panel-position';
        let pos, drag, savedScroll = 0;
        try { pos = JSON.parse(sessionStorage.getItem(key)); } catch {}
        function place(x, y) {
            const edge = 8;
            const left = Math.max(edge,Math.min(x,innerWidth-panel.offsetWidth-edge));
            const top = Math.max(edge,Math.min(y,innerHeight-(panel.classList.contains('folded') ? 72 : 190)-edge));
            card.style.maxHeight=Math.min(900,innerHeight-top-edge)+'px';
            Object.assign(panel.style,{left:left+'px',top:top+'px',right:'auto',bottom:'auto'});
        }
        function reposition() {
            if (Number.isFinite(pos?.x) && Number.isFinite(pos?.y)) place(pos.x,pos.y);
        }
        function remember() {
            try { sessionStorage.setItem(key,JSON.stringify(pos)); } catch {}
        }
        reposition();
        window.addEventListener('resize',reposition);
        header.onpointerdown = e => {
            if (!e.isPrimary || e.button!==0 || e.target.closest('button')) return;
            const rect=panel.getBoundingClientRect();
            drag={id:e.pointerId,x:e.clientX-rect.left,y:e.clientY-rect.top};
            header.setPointerCapture(e.pointerId);
        };
        header.onpointermove = e => {
            if (drag?.id!==e.pointerId) return;
            pos={x:e.clientX-drag.x,y:e.clientY-drag.y};
            place(pos.x,pos.y);
        };
        header.onlostpointercapture = e => {
            if (drag?.id===e.pointerId) { drag=null; remember(); }
        };
        header.ondblclick = e => {
            if (e.target.closest('button')) return;
            pos=null; panel.removeAttribute('style'); card.style.maxHeight=''; remember();
        };
        function fold(value) {
            const button=actionButton('fold');
            if (value) savedScroll=card.scrollTop;
            panel.classList.toggle('folded',value);
            button.title=value?'展开面板':'收起面板';
            button.setAttribute('aria-label',button.title);
            button.setAttribute('aria-expanded',String(!value));
            button.textContent=value?'＋':'−';
            reposition();
            if (!value) card.scrollTop=savedScroll;
        }
        action('fold',()=>fold(!panel.classList.contains('folded')));
        const close = () => {
            if (isBusy() || !state.modal) return;
            clearTimeout(watching);
            window.removeEventListener('resize',reposition);
            state.modal.remove();
            state.modal = null;
            document.getElementById('sycm-product-chat-exporter-launch')?.focus({preventScroll:true});
        };
        const help = () => {
            if (panel.classList.contains('folded')) fold(false);
            const guide = ui('#journey-how');
            guide.hidden = !guide.hidden;
            actionButton('help').setAttribute('aria-expanded', String(!guide.hidden));
            if (!guide.hidden) ui('.sycm-exporter-card').scrollTop = 0;
        };
        action('help',help);
        action('close',close);
        state.modal.addEventListener('keydown',e=>{
            if(e.key!=='Escape' || e.defaultPrevented) return;
            e.stopPropagation();
            if (!ui('#journey-how').hidden) { help(); actionButton('help').focus(); }
            else close();
        });
        for (const tab of state.modal.querySelectorAll('[data-step]')) tab.onclick = () => {
            const section = ui('[data-section="' + tab.dataset.step + '"]');
            section.scrollIntoView({block:'start',behavior:'instant'});
            section.querySelector('button:not(:disabled):not([hidden])')?.focus({preventScroll:true});
        };
        action('detect',async()=>{
            const q = readCurrentContext();
            if (!q || queueRangeMismatch()) return;
            const present = state.queryQueue.some(item=>sameQuery(item,q));
            stepFeedback('detect','✓ 已读取' + pageName(q) + (present ? '，已在队列中。' : '。下一步点「加入当前类别」。'));
        },'detect');
        action('queue-add',()=>addCurrentQueryToQueue(false),'queue-add');
        action('switch-range',()=>addCurrentQueryToQueue(true),'switch');
        action('queue-clear',async()=>{
            if (isBusy() || !window.confirm('清空当前队列？仅移除本次选择，其他日期队列和已采集数据都会保留。')) return;
            await commitQueue([]);
            stepFeedback('queue-add','当前队列已清空，可以重新加入类别。');
        },'queue-add');
        action('queue-run',async()=>{
            clearHints();
            if (inHistory || !readCurrentContext()) return;
            if (queueRangeMismatch()) return;
            singleResult = false;
            const selected = state.currentQuery;
            await runQueryQueue();
            // A queue may finish on a different category from the one visible on the site.
            const page = detectCurrentPerformancePage();
            let changed = page.key !== selected.pageKey || !sameQuery(selected, state.currentQuery);
            try { changed ||= !sameQuery(selected, detectExportQuery(page.key)); }
            catch (_) { changed = true; }
            if (changed) {
                const status = ui('.sycm-exporter-status');
                const message = status.textContent, failed = state.lastError;
                readCurrentContext();
                if (!queueRangeMismatch()) setStatus(message, Boolean(failed));
            }
        });
        const single = async retry => {
            if (state.runningPromise && state.pauseRequested) {
                state.pauseRequested = false;
                state.phase = 'running';
                setStatus('继续运行…');
                renderControls();
                return;
            }
            if (!retry && !inHistory && !readCurrentContext()) return;
            if (queueRangeMismatch()) return;
            clearHints();
            await runExport(retry);
            singleResult = Boolean(state.currentBatchId && await dbGet('batches',state.currentBatchId));
            renderQueue();
        };
        action('start',()=>single(false));
        action('retry',()=>single(true));
        action('pause',()=>{state.pauseRequested=true;setStatus('将在当前请求结束后暂停…');});
        action('stop',()=>{
            state.queueStopRequested=true;state.stopRequested=true;state.pauseRequested=false;
            for(const controller of state.requestControllers) controller.abort();
            setStatus('正在停止，等待本机保存完成…');
        });
        const save = async (name,queue,toWorkbench=false) => {
            exportFeedback=name;
            stepFeedback(name,'正在整理文件，请保持本页打开…');
            try { await exportPackage(queue,toWorkbench); }
            finally { exportFeedback=''; }
        };
        action('old-zip',()=>save('switch',true),'switch');
        action('queue-package',()=>save('export',!singleResult),'export');
        action('workbench-save',()=>save('export',!singleResult,true),'export');
        action('package',()=>exportPackage(false));
        action('diagnostic',()=>downloadDiagnostic());
        ['consultations','sessions','messages','manifest'].forEach((name,i)=>action(name,()=>exportSingle(i)));
        const storagePanel=ui('.journey-storage');
        storagePanel.ontoggle=()=>{if(storagePanel.open&&!isBusy())refreshStorage().catch(e=>{if(ui('[data-space-note]'))ui('[data-space-note]').textContent=storageProblem(e).message;});};
        ui('[data-old]').onchange=()=>{ui('[data-space-note]').textContent='';renderControls();};
        action('space-check',refreshStorage);
        action('old-backup',async()=>{
            const group=cleanupSelection();if(!group||isBusy())return;
            await exportPackage(true,false,group.items.map(b=>({batchId:b.id,pageKey:b.page_key})));
            ui('[data-space-note]').textContent='已请求下载。确认文件保存成功后再清理。';
        });
        action('old-remove',()=>cleanStorage(false));
        action('space-cache',()=>cleanStorage(true));
        action('history-refresh',refreshHistory);
        action('history-load',loadHistorySelection);
        ui('[data-role="history"]').onchange=renderControls;
        ui('[data-role="force-refresh"]').onchange=renderControls;
    }

    function renderProgress() {
        if (!state.modal || !state.progress) return;
        const p = state.progress;
        const silentText = p.silent ? ` ｜ 静默跳过 ${p.silent}` : '';
        state.modal.querySelector('.sycm-exporter-summary').textContent = `明细 ${p.records}/${p.expected} ｜ 本轮会话 ${p.completed}/${p.total} ｜ 成功 ${p.success} ｜ 空 ${p.empty} ｜ 失败 ${p.failed} ｜ 缓存 ${p.cache}${silentText} ｜ 消息 ${p.messages}（完成后全量校验）`;
    }

    async function refreshSummary(preloadedSnapshot) {
        if (!state.modal || !state.currentBatchId) return;
        const batchId = state.currentBatchId;
        const { batch, consultations, sessions, messages } = preloadedSnapshot || await readSnapshot(batchId);
        if (!batch || !state.modal || batchId !== state.currentBatchId) return;
        const summary = summarizeCompleteness(batch, consultations, sessions, messages);
        const cacheHits = sessions.filter(session => session.cache_hit).length;
        state.modal.querySelector('.sycm-exporter-summary').textContent = `记录 ${summary.saved_consultation_count}/${summary.platform_record_count} ｜ 聊天 ${summary.unique_chat_count} ｜ 缓存 ${cacheHits} ｜ 无聊天键 ${summary.no_chat_key_count} ｜ 成功 ${summary.success_count} ｜ 空 ${summary.empty_count} ｜ 失败 ${summary.failed_count} ｜ 未处理 ${summary.unprocessed_count} ｜ 消息 ${summary.saved_message_count} ｜ 数量异常 ${summary.message_mismatch_count}`;
        if (summary.list_conflict_count) state.modal.querySelector('.sycm-exporter-summary').textContent += ` ｜ 明细冲突 ${summary.list_conflict_count}`;
        if (!inHistory && !state.lastError && summary.complete && batch.status === 'complete') setStatus(`当前类别已采集完成。${summary.no_chat_key_count ? `其中 ${summary.no_chat_key_count} 条明细无聊天键（含静默下单或缺少关联字段），不代表都有聊天。` : ''}`);
    }

    function renderQuery(query) {
        if (!state.modal) return;
        const filters = [
            query.params.accountId ? '客服筛选' : '',
            query.params.itemId ? `商品 ${query.params.itemId}` : '',
            query.params.buyerNick ? '买家筛选' : '',
            query.params.cstStatus ? `状态代码 ${query.params.cstStatus}` : ''
        ].filter(Boolean);
        const pageLabel = PERFORMANCE_PAGES.find(page => page.key === query.pageKey)?.label || '';
        const text = ui('.sycm-exporter-query');
        const title = document.createElement('strong');
        title.textContent = pageLabel + '　' + rangeText(query);
        const line = document.createElement('div');
        line.textContent = (query.shopId && query.shopId !== 'unverified' ? '店铺 ' + query.shopId : '采集时核对店铺') +
            ' · ' + (filters.length ? filters.join('、') : '沿用网页筛选');
        text.replaceChildren(title,line);
        state.modal.querySelector('[data-action="consultations"]').textContent = query.pageKey === 'product' ? '商品咨询 CSV' : `${pageLabel.replace(/明细$/, '')}记录 CSV`;
    }



    async function refreshHistory() {
        if (!state.modal || isBusy()) return;
        const rows = (await dbAll('batches')).filter(batch => PAGE_ADAPTERS[batch.page_key]).sort((a, b) => compareAsc(cleanText(b.updated_at), cleanText(a.updated_at))).slice(0, 100);
        if (!state.modal) return;
        const select = state.modal.querySelector('[data-role="history"]');
        select.replaceChildren();
        const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = '选择本机历史任务'; select.appendChild(placeholder);
        for (const batch of rows) {
            const option = document.createElement('option'); option.value = batch.id;
            option.textContent = `${PERFORMANCE_PAGES.find(page => page.key === batch.page_key)?.label} ${batch.query_start_date}~${batch.query_end_date} 店铺${batch.shop_id || '旧版未分店'} [${batch.status}]`;
            select.appendChild(option);
        }
        renderControls();
    }

    async function loadHistorySelection() {
        if (isBusy()) throw new ExporterError('busy', '请先等待当前任务结束');
        const id = state.modal?.querySelector('[data-role="history"]').value;
        if (!id) { setStatus('先在下拉框选择已采集任务，再查看；当前采集结果不受影响。'); return; }
        const batch = await dbGet('batches', id);
        if (isBusy()) throw new ExporterError('busy', '任务已经开始，请结束后再切换历史任务');
        if (!batch) throw new ExporterError('no_batch', '历史任务不存在');
        state.currentQuery = { pageKey: batch.page_key, source: batch.source, path: PAGE_ADAPTERS[batch.page_key].path, params: { ...batch.query_params }, signature: batch.query_signature, startDate: batch.query_start_date, endDate: batch.query_end_date, batchId: batch.id, shopId: batch.shop_id || '' };
        state.currentPage = PERFORMANCE_PAGES.find(page => page.key === batch.page_key);
        state.currentBatchId = batch.id;
        renderQuery(state.currentQuery);
        clearHints();
        inHistory = singleResult = true;
        renderQueue();
        setStatus('正在查看历史任务。要回到网页当前日期，请点「读取当前查询」。');
        await refreshSummary();
        renderControls();
    }

    function openPanel() {
        if (state.modal) return;
        addStyles();
        const modal = document.createElement('div');
        modal.id = 'sycm-product-chat-exporter-modal';
        modal.innerHTML = panelHtml();
        document.body.appendChild(modal);
        state.modal = modal;
        attachActions();
        inHistory = singleResult = false;
        actionButton('help').focus({preventScroll:true});
        renderQueue();
        renderControls();


        restoreQueue().then(async () => {
            if (!state.modal || isBusy()) return;
            readCurrentContext();
            await inspectSpace();
            await refreshHistory();
        }).catch(error => setStatus(error.message,true));
    }

    function isTargetPage(locationLike) {
        const current = locationLike || location;
        const pathname = String(current.pathname || '').replace(/\/+$/, '');
        return current.hostname === 'sycm.taobao.com'
            && pathname === '/qos/service/frame/performance/detail/new';
    }

    function bootstrap() {
        installNetworkObserver();
        const syncLaunchButton = () => {
            const existing = document.getElementById('sycm-product-chat-exporter-launch');
            if (!isTargetPage()) {
                if (existing) existing.remove();
                return;
            }
            if (!document.body || existing) return;
            addStyles();
            const button = document.createElement('button');
            button.id = 'sycm-product-chat-exporter-launch';
            button.textContent = '导出绩效聊天';
            button.onclick = openPanel;
            document.body.appendChild(button);
        };
        syncLaunchButton();
        // Lightweight route hooks instead of subtree MutationObserver on document.documentElement
        window.addEventListener('hashchange', syncLaunchButton);
        window.addEventListener('popstate', syncLaunchButton);
        window.setInterval(syncLaunchButton, 2000);
    }

    return {
        bootstrap,
        _test: {
            queryFromUrl,
            panelHtml,
            queueCoverage,
            assertQueueRange,
            stopAtSafePoint,
            stableHash,
            csvEscape,
            compareAsc,
            normalizeDate,
            normalizeTimestamp,
            isSilentAccount,
            buildDataId,
            buildLostDataId,
            buildChatKey,
            buildConsultationId,
            extractUrls,
            extractProductId,
            inferMessageType,
            normalizeConsultation,
            normalizeLostRecord,
            normalizePerformanceRecord,
            isSellerName,
            inferBuyerRaw,
            normalizeMessage,
            buildBatchMessageId,
            collectPaginatedRows,
            collectProductPages,
            auditProductPages,
            summarizeCompleteness,
            isAllowedRequestUrl,
            validateHttpStatus,
            validateApiPayload,
            isTargetPage,
            detectPageFromSignals,
            sanitizeDiagnosticValue,
            sanitizeRequestParameters,
            describeRequestBody,
            summarizeApiResources,
            summarizeDataResources,
            describeDiagnosticSchema,
            canonicalCacheMessages,
            materializeCacheMessages,
            cacheReusable,
            cacheFromSession,
            selectActiveSnapshot,
            scopeQuery,
            savedQuery,
            buildZip,
            updateCrc32Bytes,
            makeExportFiles,
            makeManifest,
            packageName,
            sortQueueQueries,
            calculateWorkerCount,
            shouldVerifyInitialEmptyChats,
            SessionWriteBuffer,
            AdaptivePacer,
            assertAllowedUrl: typeof location === 'undefined' ? null : assertAllowedUrl
        }
    };
});
