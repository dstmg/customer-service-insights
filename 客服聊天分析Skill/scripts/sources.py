"""Read only the selected local file. Never extract ZIP paths or execute input."""
import csv
import hashlib
import io
import json
import re
import zipfile
from datetime import date
from pathlib import PurePosixPath

PAGES = dict(reception='接待', transaction='成交', lost='流失', quality='质量',
             product='商品', after_sale='售后')
MIB = 1024 ** 2
LIMIT = 1024 * MIB
PLATFORM = re.compile(r'^(当前用户来自|系统提醒[：:]|请尽快回复，避免超时|请做好用户接待|买家正在向您提出|由 .+ 转交给 .+|领券提醒$|商家的服务是否解决了您的问题|识别到您遇到售后问题|温馨提示：点击自助|若您需要开发票，可点此选择订单|订单号\s*[:：]|卖家努力备货中)')
PRIVATE = re.compile(r'https?://\S+|[\w.+-]+@[\w.-]+\.[a-zA-Z]+|(?:微信号?|vx|电话|手机号|收件人|地址|联系人)\s*[:：]?\s*[^\n，。；;]{2,100}|(?<!\d)1[3-9](?:[ -]?\d){9}|\d{6,}', re.I)


def clean(value, names=()):
    text = str(value or '')
    for n in sorted(set(str(x) for x in names if x and len(str(x)) >= 2), key=len, reverse=True):
        text = text.replace(n, '[身份]')
    return PRIVATE.sub('[已隐藏]', text)


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def check(condition, message):
    if not condition:
        raise ValueError(message)


def fingerprint(path):
    h = hashlib.sha256()
    with path.open('rb') as src:
        for block in iter(lambda: src.read(MIB), b''):
            h.update(block)
    return h.hexdigest()


def schema(db):
    db.executescript("""
    CREATE TABLE meta(k TEXT PRIMARY KEY, val TEXT NOT NULL);
    CREATE TABLE rec(page TEXT, rid TEXT, chat TEXT, staff TEXT, buyer TEXT, hour INTEGER,
       product TEXT, title TEXT, reason TEXT, score TEXT, pay TEXT, ord TEXT, refund TEXT,
       state TEXT, PRIMARY KEY(page,rid));
    CREATE INDEX rec_chat ON rec(chat,page);
    CREATE INDEX rec_order ON rec(page,ord);
    CREATE TABLE session(page TEXT, chat TEXT, expected INTEGER, PRIMARY KEY(page,chat));
    CREATE TABLE msg(n INTEGER PRIMARY KEY,chat TEXT, mid TEXT, stamp TEXT, role TEXT,
       staff TEXT, text TEXT, sig TEXT, platform INTEGER, UNIQUE(chat,mid));
    CREATE INDEX msg_order ON msg(chat,stamp,n);
    CREATE TABLE context(chat TEXT PRIMARY KEY, details TEXT);
    CREATE TABLE job(id INTEGER PRIMARY KEY, state TEXT DEFAULT 'pending', error TEXT, digest TEXT);
    CREATE INDEX job_state ON job(state,id);
    CREATE TABLE part(id INTEGER PRIMARY KEY, batch INTEGER, chat INTEGER, payload TEXT, result TEXT);
    CREATE INDEX part_batch ON part(batch);
    CREATE INDEX part_chat ON part(chat);
    """)


def rows(z, name, required):
    with z.open(name) as raw, io.TextIOWrapper(raw, encoding='utf-8-sig', newline='') as stream:
        r = csv.DictReader(stream, strict=True)
        fields = r.fieldnames or []
        check(set(required) <= set(fields) and len(set(fields)) == len(fields), 'CSV 表头不符')
        for row in r:
            check(None not in row and None not in row.values(), 'CSV 列数不符')
            yield row


def record(db, page, row):
    key = row['明细记录ID']
    check(key.strip(), '明细缺少 ID')
    t = re.search(r'[ T]([01]\d|2[0-3]):[0-5]\d', row.get('开始时间', ''))
    buyer = row.get('买家匿名ID', '')
    db.execute('INSERT INTO rec VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', (
        page, key, row['聊天键'], clean(row.get('客服显示名') or row.get('客服账号')),
        hashlib.sha256(buyer.encode()).hexdigest() if buyer else '', int(t[1]) if t else None,
        row.get('商品ID', ''), clean(row.get('商品标题')), clean(row.get('一级原因')),
        clean(row.get('评价分数')), clean(row.get('支付状态')), row.get('订单ID', ''),
        row.get('实际退款金额', ''), row['采集状态']))


def message(db, chat, mid, stamp, role, text, staff='', names=(), platform=None):
    check(isinstance(text, str) and isinstance(mid, str) and mid.strip() and chat, '消息缺少标识或文本字段')
    signature = hashlib.sha256(dump([stamp, role, text]).encode()).hexdigest()
    if platform is None:
        platform = bool(PLATFORM.match(text))
    cur = db.execute('INSERT INTO msg(chat,mid,stamp,role,staff,text,sig,platform) VALUES(?,?,?,?,?,?,?,?) '
                     'ON CONFLICT(chat,mid) DO NOTHING',
                     (chat, mid, stamp, role, clean(staff), clean(text, names), signature, platform))
    if not cur.rowcount:
        previous = db.execute('SELECT sig FROM msg WHERE chat=? AND mid=?', (chat, mid)).fetchone()
        check(previous[0] == signature, '跨类重复消息内容冲突，请核对原始导出')


def read_page(db, z, names, manifest, folder):
    p = manifest['page_key']

    def find(pattern):
        matches = [n for n in names if PurePosixPath(n).parent == folder and
                   re.search(pattern, PurePosixPath(n).name)]
        check(len(matches) == 1, PAGES[p] + '文件缺失或同类文件重复')
        return matches[0]

    nr = ns = nm = 0
    for r in rows(z, find(r'_(records|consultations)_.*\.csv$'), ['明细记录ID', '聊天键', '采集状态']):
        record(db, p, r)
        nr += 1
    counts = {}
    for r in rows(z, find(r'_chat_sessions_.*\.csv$'), ['聊天键', '消息数']):
        k = r['聊天键']
        check(k.strip() and k not in counts, '会话键空白或重复')
        counts[k] = int(r['消息数'])
        db.execute('INSERT INTO session VALUES(?,?,?)', (p, k, counts[k]))
        ns += 1
    check(set(counts) == {k for k, in db.execute("SELECT DISTINCT chat FROM rec WHERE page=? AND chat<>''", (p,))},
          '明细和会话的聊天键不一致')
    db.execute('CREATE TEMP TABLE seen(chat,mid,PRIMARY KEY(chat,mid)) WITHOUT ROWID')
    with z.open(find(r'_messages_.*\.jsonl$')) as f:
        while True:
            line = f.readline(8*MIB+1)
            if not line:
                break
            check(len(line) <= 8*MIB, '单行消息超过 8 MiB')
            if not line.strip():
                continue
            m = json.loads(line)
            k, mid = m['chat_key'], m['global_message_id']
            check(k in counts, '消息找不到对应会话')
            db.execute('INSERT INTO seen VALUES(?,?)', (k, mid))
            counts[k] -= 1
            role = m.get('sender_role', 'unknown')
            staff = m.get('staff_display_name') or m.get('staff_account_name') or m.get('staff')
            sender = m.get('sender_display')
            if sender and sender not in (staff, m.get('staff_account_name')):
                staff = sender
            message(db, k, mid, m.get('timestamp') or m.get('timestamp_raw') or '', role, m['text'],
                    staff if role == 'seller' else '', [m.get(field) for field in
                    ('buyer_raw','buyer_masked','buyer_anonymous','sender_display','receiver_display','staff_account_name')])
            nm += 1
    db.execute('DROP TABLE seen')
    check(not any(counts.values()), '逐会话消息数与清单不符')
    check((nr, ns, nm) == (manifest['saved_consultation_count'], manifest['unique_chat_count'],
                           manifest['saved_message_count']), PAGES[p]+'实际条数与清单不符')
    return {'records': nr, 'sessions': ns, 'messages': nm,
            'complete': manifest.get('complete') is True and nr == manifest.get('platform_record_count')}


def from_zip(db, path):
    csv.field_size_limit(8*MIB)
    info = {'pages': {}, 'type': 'ZIP', 'warnings': []}
    with zipfile.ZipFile(path) as z:
        items = z.infolist()
        check(len(items) <= 200 and sum(i.file_size for i in items) <= LIMIT, '超过 200 个文件或解压超过 1 GiB')
        names = set()
        manifests = []
        for item in items:
            n = item.filename
            parts = PurePosixPath(n)
            check(n not in names and not parts.is_absolute() and '..' not in parts.parts and
                  '\\' not in n and not item.flag_bits & 1 and item.compress_type in (0, 8),
                  'ZIP 路径、加密或压缩方式不支持')
            names.add(n)
            if re.search(r'_export_manifest_.*\.json$', parts.name):
                check(item.file_size <= 16*MIB, '清单过大')
                manifests.append((json.loads(z.read(item)), parts.parent))
            elif parts.name == '数据包清单.json':
                check(item.file_size <= 16*MIB, '队列清单过大')
                if not json.loads(z.read(item)).get('complete'):
                    info['warnings'].append('原队列标为未采集完整')
        check(manifests, '缺少采集清单，请选绩效队列备份 ZIP')
        for m, folder in manifests:
            p = m['page_key']
            check(p in PAGES and p not in info['pages'], '类别未知或重复，请每类保留一个任务')
            shop = str(m.get('shop_id') or '')
            a, b = m['query_start_date'], m['query_end_date']
            check(shop and date.fromisoformat(a) <= date.fromisoformat(b), '店铺或日期无效')
            if info['pages']:
                check((shop,a,b) == (info['shop'],info['start'],info['end']), '多店或多期请分开处理')
            info.update(shop=shop, start=a, end=b)
            info['pages'][p] = read_page(db,z,names,m,folder)
            if not info['pages'][p]['complete']:
                info['warnings'].append(PAGES[p]+'清单标记不完整或平台条数有差异')
    missing = [v for k,v in PAGES.items() if k not in info['pages']]
    if missing:
        info['warnings'].append('未提供'+ '、'.join(missing)+'明细')
    return info


def from_task(db, path):
    check(path.stat().st_size <= 128*MIB, '任务 JSON 超过 128 MiB，建议使用原始队列 ZIP')
    task = json.loads(path.read_bytes())
    check(task.get('format') == 'journey-local-ai-task' and task.get('batches'), '请选择工作台导出的任务 JSON')
    meta = {'type':'JSON','warnings':[], 'pages':{}, 'task_id':task.get('task_id'),
            'shop':'任务未提供','start':task.get('range',{}).get('start',''),
            'end':task.get('range',{}).get('end','')}
    db.execute('CREATE TEMP TABLE seen_json(chat,mid,PRIMARY KEY(chat,mid)) WITHOUT ROWID')
    seen, truncated, cov = set(), 0, None
    for batch in task['batches']:
        check(batch['batch_id'] not in seen, '批次重复')
        seen.add(batch['batch_id'])
        packet = batch['input']
        context = packet.get('context',{})
        if 'coverage' in context:
            if cov is None:
                cov = context['coverage']
            check(cov == context['coverage'], '任务中各批覆盖统计不一致')
        linked = {x['chat']: x for x in context.get('linked',[])}
        if 'linked' in context:
            check(len(linked)==len(context['linked']) and set(linked)=={c['id'] for c in packet['conversations']},
                  '任务 JSON 的关联明细与会话不一致')
        for c in packet['conversations']:
            k = c['id']
            check(isinstance(k,str) and k.strip(), '会话 ID 为空')
            db.execute('INSERT INTO session VALUES(?,?,?)', ('task', k, len(c['messages'])))
            link = linked.get(k,{})
            details = {'类别':[clean(v) for v in c.get('categories',[])],
                       '商品':[clean(v) for v in link.get('product_titles',[])],
                       '售后原因':[clean(v) for v in link.get('after_sale_reasons',[])],
                       '评价':[clean(v) for v in link.get('evaluation_values',[])]}
            db.execute('INSERT INTO context VALUES(?,?)',(k,dump(details)))
            truncated += int(bool(c.get('truncated')))
            for i, m in enumerate(c['messages']):
                db.execute('INSERT INTO seen_json VALUES(?,?)',(k,m['id']))
                message(db,k,m['id'],str(i).zfill(10),m['role'],m['text'],platform=False)
    count = db.execute('SELECT count(*) FROM session').fetchone()[0]
    target = task.get('coverage',{})
    check(target.get('chats',count)==count and target.get('batches',len(seen))==len(seen), '任务覆盖数不符')
    meta['original'] = target.get('total_with_messages',count)
    meta['truncated'] = max(truncated,target.get('truncated_chats',0))
    meta['omitted'] = target.get('omitted_platform_messages',0)
    meta['coverage'] = cov or []
    check(count>0 and meta['original']>=count and 0<=meta['truncated']<=count,'任务范围异常')
    if meta['truncated']:
        meta['warnings'].append('上游已截取 %s 段，无法还原缺失内容'%meta['truncated'])
    if count != meta['original']:
        meta['warnings'].append('仅选中 %s / %s 段'%(count,meta['original']))
    return meta
