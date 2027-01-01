"""Offline, escaped, single-file reports. No chat transcripts or DB embedded."""
from collections import Counter, defaultdict
from html import escape
import os
import hashlib
from pathlib import Path
import tempfile

from sources import PAGES, check, clean, dump
import json


def esc(value):
    return escape(str(value))


def chart(label, values, unit='', note='', limit=8):
    rows=list(values)
    if not rows:
        return ''
    maximum=max(1,max(v for _,v in rows))
    def group(items):
        return '<ul>'+''.join(
            f'<li><span>{esc(k)}</span><strong>{v:,} {esc(unit)}</strong>'
            f'<meter aria-label="{esc(k)}" min="0" max="{maximum}" value="{v}"></meter></li>'
            for k,v in items)+'</ul>'
    html=f'<h2>{esc(label)}</h2><figure class="chart-list">'+group(rows[:limit])
    if len(rows)>limit:
        html+=f'<details><summary>再看 {len(rows)-limit} 项</summary>{group(rows[limit:])}</details>'
    return html+f'<figcaption>{esc(note)}</figcaption></figure>'


def details(db, info):
    pages=[]
    def query(sql):
        return db.execute(sql).fetchall()
    def bars(label,sql,unit='条',note=''):
        return chart(label,query(sql),unit,note)
    def products(page, label):
        return bars(label, f"""
          SELECT coalesce(nullif(max(title),''),'未标标题') || ' · ' || product, count(*)
          FROM rec WHERE page='{page}' AND product<>'' GROUP BY product ORDER BY 2 DESC,1 LIMIT 100""",
                    '条','按商品 ID 汇总，最多展示前 100 款。同一段咨询可能关联多款商品。')

    for page,counts in info['pages'].items():
        name=PAGES[page]+'明细'
        body=f"<p>{counts['records']:,} 条明细 · {counts['sessions']:,} 段关联会话 · {counts['messages']:,} 条消息</p>"
        if not counts['complete']:
            body+='<p class="notice">本类原始数据不完整。</p>'
        if page=='reception':
            hourly=dict(query("SELECT hour,count(*) FROM rec WHERE page='reception' AND hour IS NOT NULL GROUP BY hour"))
            if hourly:
                top=max(hourly.values())
                low=min(hourly.values())
                def hours(n):
                    return '、'.join(f'{k:02}:00' for k,v in hourly.items() if v==n)
                body+=chart('一天里什么时候咨询多',[(f'{i:02}:00',hourly.get(i,0)) for i in range(24)],'条',
                            f'按接待开始时间统计 {sum(hourly.values()):,} 条。最高 {hours(top)}（{top} 条），最低非零 {hours(low)}（{low} 条）。0 代表未见记录。',24)
            body+=bars('各客服接待量',"""SELECT staff,count(*) FROM rec WHERE page='reception'
                AND staff<>'' GROUP BY staff ORDER BY 2 DESC,1""",'条','接待记录按原表客服归属，多次接待可重复。')
            body+=bars('各客服接待买家',"""SELECT staff,count(DISTINCT buyer) FROM rec WHERE page='reception'
                AND staff<>'' AND buyer<>'' GROUP BY staff ORDER BY 2 DESC,1""",'人','按非空买家匿名 ID 在各客服内去重，跨客服可能重复。')
            body+=bars('店铺侧发言量',"""SELECT staff,count(*) FROM msg WHERE role='seller' AND platform=0
              AND staff<>'' AND trim(text)<>'' GROUP BY staff ORDER BY 2 DESC,1""",'条',
              '全包去重消息。优先按发送者，缺失时按消息关联客服。已过滤可识别的通知，可能包含自动回复。')
        elif page=='product':
            body+=products(page,'咨询最多的商品')
        elif page=='lost':
            body+=bars('流失会话涉及哪些商品',"""
              WITH unique_product AS (
              SELECT chat,max(product) sku,max(title) title FROM rec
              WHERE page='product' AND chat<>'' AND product<>'' GROUP BY chat HAVING count(DISTINCT product)=1)
              SELECT u.title || ' · ' || u.sku,count(DISTINCT r.chat)
              FROM rec r JOIN unique_product u ON u.chat=r.chat
              WHERE r.page='lost' GROUP BY u.sku ORDER BY 2 DESC,1 LIMIT 100""",
              '段','仅计同聊天键能关联到唯一咨询商品的流失会话，无法据此认定流失原因。')
        elif page=='after_sale':
            body+=products(page,'售后涉及哪些商品')
            body+=bars('平台售后原因',"""SELECT reason,count(*) FROM rec WHERE page='after_sale' AND reason<>''
                    GROUP BY reason ORDER BY 2 DESC,1""")
            body+=bars('有实际退款金额的商品',"""SELECT max(title) || ' · ' || product,count(*) FROM rec
                    WHERE page='after_sale' AND product<>'' AND cast(refund AS REAL)>0
                    GROUP BY product ORDER BY 2 DESC,1 LIMIT 100""",'条','只统计实际退款金额大于零的售后记录。')
            matched=query("""SELECT count(*) FROM rec a WHERE a.page='after_sale' AND a.ord<>''
                AND EXISTS(SELECT 1 FROM rec t WHERE t.page='transaction' AND t.ord=a.ord)""")[0][0]
            if matched:
                body+=f'<p>有 {matched:,} 条售后记录能按同一订单 ID 对上成交表。同一订单可有多次售后。</p>'
        elif page=='transaction':
            body+=bars('支付状态',"""SELECT pay,count(*) FROM rec WHERE page='transaction' AND pay<>'' GROUP BY pay ORDER BY 2 DESC,1""")
        elif page=='quality':
            body+=bars('有记录的评价分数',"""SELECT score,count(*) FROM rec WHERE page='quality' AND score NOT IN ('','-') GROUP BY score ORDER BY 2 DESC,1""",
                       '条','未填评价不计入分数分布。')
        body+=bars('采集情况',f"""SELECT CASE state WHEN 'success' THEN '已读取' WHEN 'empty' THEN '空聊天'
             WHEN 'no_chat_key' THEN '没有聊天键' WHEN 'silent_no_chat' THEN '静默下单'
             WHEN 'failed' THEN '采集失败' ELSE '其他状态' END,count(*) FROM rec
             WHERE page='{page}' GROUP BY 1 ORDER BY 2 DESC""")
        pages.append(dict(id=page,label=name,body=f'<h1>{name}</h1>'+body))
    return pages


def findings(db):
    topics,answers=Counter(),Counter()
    examples=defaultdict(list)
    def count(rows,chat):
        if not rows or any(not r for r in rows):
            return
        seen=set()
        for row in rows:
            result=json.loads(row)
            answers[result['answer']]+=1
            for t in result['topics']:
                if t in seen:
                    continue
                seen.add(t)
                topics[t]+=1
                if len(examples[t])<2:
                    examples[t].append((chat,result))
    previous=None
    rows=[]
    for chat,raw in db.execute('SELECT chat,result FROM part ORDER BY chat,id'):
        if chat!=previous:
            count(rows,previous)
            rows=[]
        previous=chat
        rows.append(raw)
    count(rows,previous)
    blocks=[]
    highlights=[]
    actions=[]
    seen_actions=set()
    # Keep full counts in the local ledger. Keep representative examples in HTML.
    for topic,_ in topics.most_common(30):
        sample=examples[topic]
        chosen=next(((c,r) for c,r in sample if r['answer']!='答到点' and r.get('action')),sample[0])
        num,item=chosen
        if len(highlights)<3:
            highlights.append(f'<article><h3>{esc(topic)} · {topics[topic]:,} 段</h3>'
                              f'<p>{esc(item["observation"])}</p><small>案例 C{num:05} · {esc(item["answer"])}</small></article>')
        if item.get('action') and item['action'] not in seen_actions and len(actions)<10:
            seen_actions.add(item['action'])
            aid=hashlib.sha256(dump([topic,item['action']]).encode()).hexdigest()[:20]
            owner=esc(item.get('owner','客服主管'))
            metric=esc(item.get('check','下次抽查同类对话，核对首次答到点和需要追问的会话数。'))
            actions.append(f'<article><h3>{esc(topic)}</h3><p>{esc(item["action"])}</p>'
                           f'<p>建议由{owner}跟进。{metric}</p><small>参考 C{num:05}</small>'
                           f'<details><summary>记录改动</summary><form class="change-record" data-change="{aid}">'
                           '<label>负责人 <input name="owner"></label> <label>改动日期 <input name="date" type="date"></label>'
                           '<label>改了什么，下次看到了什么<textarea name="notes"></textarea></label>'
                           '<button class="report-button">保存到本机</button></form></details></article>')
        for chat,r in sample:
            text=f'<article><h3>{esc(topic)}</h3><small>C{chat:05} · {esc(r["answer"])}</small>'
            text+=f'<p>{esc(r["observation"])}</p>'
            for e in r['evidence']:
                role={'buyer':'买家','seller':'店铺'}.get(e['role'],'身份未知')
                text+=f'<blockquote>{role} · {esc(e["id"])}　{esc(e["quote"])}</blockquote>'
            if r.get('action'):
                text+='<p><b>建议改法</b>　'+esc(r['action'])+'</p>'
            if r.get('reply'):
                text+='<div><b>回复示例</b><p data-reply>'+esc(r['reply'])+'</p><button class="report-button" data-copy-reply>复制话术</button></div>'
            blocks.append(text+'</article>')
    return topics,answers,blocks,highlights,actions


def report(db,info,work,partial):
    check(info['complete'] or partial,'仍有待处理或失败的会话。请续跑，或用 report --partial 查看进度版')
    status='已复核可读会话' if info['complete'] else '进度版 · 尚未读完'
    if not info['readable']:
        status='只有统计 · 没有可读聊天'
    summary=(f"{status}　{info['reviewed']:,} / {info['readable']:,} 段"
             f"<br>待处理 {info['pending']:,} 段　失败涉及 {info['failed']:,} 段")
    home='<h1>客服聊天记录分析</h1>'
    period=(esc(info['start'])+' 至 '+esc(info['end'])+' · ') if info['start'] and info['end'] else ''
    home+=f'<p class="meta">{period}{esc(info["type"])} · V16</p>'
    home+='<div class="notice">'+summary+'<br>'+f"共 {info['sessions']:,} 段会话，去重后 {info['messages']:,} 条消息。"
    for w in info['warnings']:
        home+='<br>'+esc(w)
    home+='</div>'
    topics,answers,examples,highlights,actions=findings(db)
    home+=chart('买家常问什么',topics.most_common(100),'段','同一段聊天问了几次相同问题，只计一次。一段聊天可以涉及多个问题。'+('仅列前 100 项。' if len(topics)>100 else ''))
    if highlights:
        home+='<h2>先看这几段</h2>'+''.join(highlights)
    chapters=details(db,info)
    if chapters:
        home+='<h2>已提供的明细</h2><div class="detail-launch">'
        for c in chapters:
            home+=f'<a href="#{c["id"]}">{c["label"]}<span>{info["pages"][c["id"]]["records"]:,} 条</span></a>'
        home+='</div>'
    elif info.get('coverage'):
        home+=chart('原始整包明细',[(v['category'],int(v['records'])) for v in info['coverage'] if v.get('provided')],
                    '条','上游工作台的整包汇总，可能大于选中的聊天范围。')
    if answers:
        home+=chart('客服答到点了吗',answers.most_common(),'个片段','只统计已复核完整的会话。长会话分段判断，无法从单段确认时归入无法判断。')
    if examples:
        body='<h1>从原话看怎么改</h1><p>按高频主题展示，每个主题最多举两段。</p>'
        body+=''.join(examples[:3])
        if len(examples)>3:
            body+='<details><summary>查看更多案例</summary>'+''.join(examples[3:])+'</details>'
        chapters.insert(0,dict(id='cases',label='原话和改法',body=body))
        home+='<p><a href="#cases">查看聊天原话和回复示例 →</a></p>'
    if actions:
        body='<h1>下一步怎么改</h1>'+''.join(actions)+'<button class="report-button" data-export-changes>下载改动记录</button>'
        chapters.insert(1,dict(id='actions',label='改动清单',body=body))
    scope='<h1>范围与进度</h1><p>'+summary+'</p>'
    if info['type']=='ZIP':
        scope+='<p>店铺标识尾号 '+esc(info['shop'][-4:])+' · 数据日期见总览</p>'
    scope+=chart('会话覆盖',[('已复核',info['reviewed']),('待处理',info['pending']),('失败涉及',info['failed']),
                ('无可读正文',info['sessions']-info['readable'])],'段','含失败片段的会话优先归入失败，全部片段通过才计入已复核。')
    scope+=chart('批次状态',[(label,info['batches'].get(k,0)) for k,label in
                 [('done','完成'),('pending','待处理'),('failed','失败')]],'批')
    scope+=f"<p>本地逐条读取 {info['messages']:,} 条消息，排除识别出的平台通知 {info['notices']:,} 条。空文本不提交复核。共拆成 {info['parts']:,} 个片段。</p>"
    if info['type']=='JSON':
        scope+=f"<p>上游全包 {esc(info['original'])} 段，已截取 {info['truncated']} 段，已省略 {esc(info['omitted'])} 条通知。这里只能核对任务中保留的文字。</p>"
    scope+='<p>以已提交且引用校验通过的判断计数。原始明细、会话、消息分别计数，各类别可能重叠。</p>'
    scope+='<small>本机任务 '+esc(info['source'][:12])+'</small>'
    chapters=[dict(id='home',label='总览',body=home),*chapters,dict(id='scope',label='范围与进度',body=scope)]
    goals=[dict(id='',label='全部章节')]
    for section,label,ids in [('service','客服回复',['cases','actions','reception','quality']),
                              ('goods','商品和售后',['product','lost','after_sale','transaction']),
                              ('actions','本周改动',['actions'])]:
        if any(c['id'] in ids for c in chapters):
            goals.append(dict(id=section,label=label))
            for chapter in chapters:
                if chapter['id'] in ids:
                    chapter.setdefault('goals',[]).append(section)
    template=(Path(__file__).resolve().parents[1]/'assets'/'report.html').read_text(encoding='utf-8-sig')
    script=('<script>const REPORT_ID='+dump(info['source'])+';const REPORT_GOALS='+dump(goals)+';const REPORT=')+dump(chapters).replace('<',r'\u003c')+';</script>'
    html=template.replace('<script src="report-data.js"></script>',script)
    output=work/('报告.html' if info['complete'] else '进度版.html')
    with tempfile.NamedTemporaryFile('w',encoding='utf-8',dir=work,delete=False) as tmp:
        tmp.write(html)
    os.replace(tmp.name,output)
    return dict(report=str(output.resolve()),complete=info['complete'],reviewed=info['reviewed'],
                readable=info['readable'],pending=info['pending'],failed=info['failed'])
