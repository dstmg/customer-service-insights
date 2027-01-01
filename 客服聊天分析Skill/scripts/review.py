"""V16 offline preparation, resumable review ledger and report entry point."""
import argparse
import json
import os
import sqlite3
import sys
import tempfile
from pathlib import Path

from sources import (LIMIT, PAGES, check, clean, dump, fingerprint, from_task,
                     from_zip, schema)

STATES = ('答到点','只答了一部分','没答到点','待回传','口径不一','未见回复','无法判断','无实质问题')


def context(db, chat):
    row = db.execute('SELECT details FROM context WHERE chat=?',(chat,)).fetchone()
    if row:
        return json.loads(row[0])
    rows = db.execute('SELECT DISTINCT page,title,reason,score FROM rec WHERE chat=? ORDER BY page,title',(chat,))
    values = {'类别':[], '商品':[], '售后原因':[], '评价':[]}
    for page,title,reason,score in rows:
        for field,val in zip(values,[PAGES[page],title,reason,score]):
            if val and val not in values[field] and len(values[field])<6:
                values[field].append(val[:120])
    return {k:v for k,v in values.items() if v}


def fragments(db, key, limit):
    """Preserve message order and identify each piece of a very long message."""
    msgs, size = [], 0
    for mid, role, txt in db.execute(
            "SELECT n,role,text FROM msg WHERE chat=? AND platform=0 AND text<>'' ORDER BY stamp,n",(key,)):
        if not txt.strip():
            continue
        step = max(128,limit//2)
        for start in range(0,len(txt),step):
            m = {'id':f'M{mid}.{1+start//step}', 'role':role, 'text':txt[start:start+step]}
            cost = len(dump(m))+1
            if msgs and (size+cost>limit or len(msgs)>=100):
                yield msgs
                msgs, size = [], 0
            msgs.append(m)
            size += cost
    if msgs:
        yield msgs


def plan(db, limit, maximum):
    batch, used, count, pid = 0, 0, 0, 0
    for cid,(key,) in enumerate(db.execute('SELECT DISTINCT chat FROM session ORDER BY chat'),1):
        ctx = context(db,key)
        budget = max(256,limit-len(dump(ctx))-160)
        for number, messages in enumerate(fragments(db,key,budget),1):
            pid += 1
            body = dump(dict(part=f'P{pid}', chat=f'C{cid:05}', segment=number,
                             context=ctx, messages=messages))
            if not batch or used+len(body)>limit or count>=maximum:
                batch += 1
                count = used = 0
                db.execute('INSERT INTO job(id) VALUES(?)',(batch,))
            db.execute('INSERT INTO part(id,batch,chat,payload) VALUES(?,?,?,?)',(pid,batch,cid,body))
            used += len(body)
            count += 1


def meta(db):
    return json.loads(db.execute("SELECT val FROM meta WHERE k='run'").fetchone()[0])


def progress(db):
    info = meta(db)
    states = dict(db.execute('SELECT state,count(*) FROM job GROUP BY state'))
    reviewed, failed, pending = db.execute("""
       SELECT coalesce(sum(missing=0),0),coalesce(sum(bad>0),0),coalesce(sum(missing>0 AND bad=0),0)
       FROM (SELECT chat,sum(result IS NULL) missing, sum(state='failed') bad
             FROM part JOIN job ON job.id=part.batch GROUP BY chat)
    """).fetchone()
    return dict(info, reviewed=reviewed, failed=failed, pending=pending, batches=states,
                complete=(reviewed==info['readable'] and failed+pending==0))


def prepare(path, work, limit, maximum):
    check(path.is_file() and 0<path.stat().st_size<=LIMIT, '文件不存在、空白或超过 1 GiB')
    check(2000<=limit<=50000 and 1<=maximum<=60, '分批目标为 2000–50000 字符，1–60 段')
    work.mkdir(parents=True,exist_ok=True)
    target=work/'review.sqlite3'
    digest=fingerprint(path)
    if target.exists():
        db=connect(target)
        try:
            check(meta(db)['source']==digest,'此目录属于另一份数据，请指定新的工作目录')
            return progress(db)
        finally:
            db.close()
    fd, tmp=tempfile.mkstemp(dir=work,suffix='.sqlite3')
    os.close(fd)
    try:
        db=sqlite3.connect(tmp)
        try:
            db.execute('PRAGMA temp_store=FILE')
            schema(db)
            with db:
                info=(from_zip if path.suffix.lower()=='.zip' else from_task)(db,path)
                info.update(source=digest,version=16,chars=limit,max_parts=maximum)
                plan(db,limit,maximum)
                info['sessions']=db.execute('SELECT count(DISTINCT chat) FROM session').fetchone()[0]
                info['messages'],info['notices']=db.execute(
                    'SELECT count(*),coalesce(sum(platform),0) FROM msg').fetchone()
                info['readable']=db.execute('SELECT count(DISTINCT chat) FROM part').fetchone()[0]
                info['parts']=db.execute('SELECT count(*) FROM part').fetchone()[0]
                info['original_batches']=db.execute('SELECT count(*) FROM job').fetchone()[0]
                db.execute("INSERT INTO meta VALUES('run',?)",(dump(info),))
                check(fingerprint(path)==digest,'导入期间源文件变化，请重试')
            result=progress(db)
        finally:
            db.close()
        # Atomically publish a complete database, never replace another run.
        if os.name=='nt':
            os.rename(tmp,target)  # Windows refuses an existing destination.
        else:
            os.link(tmp,target)
        return result
    finally:
        Path(tmp).unlink(missing_ok=True)


def connect(path):
    check(path.is_file(),'没有找到进度库，请先运行 prepare')
    db=sqlite3.connect(path,timeout=20)
    db.execute('PRAGMA trusted_schema=OFF')
    return db


def view(db,pid):
    check(pid.startswith('P') and pid[1:].isdigit(),'请输入片段号，如 P2')
    row=db.execute('SELECT payload FROM part WHERE id=?',(int(pid[1:]),)).fetchone()
    check(row,'找不到此片段')
    return json.loads(row[0])


def next_batch(db):
    job=db.execute("SELECT id FROM job WHERE state='pending' ORDER BY id LIMIT 1").fetchone()
    if not job:
        return {'next':None,'status':progress(db)}
    parts=[]
    for pid,p,more in db.execute('''SELECT a.id,a.payload,EXISTS(
            SELECT 1 FROM part b WHERE b.id=a.id+1 AND b.chat=a.chat)
            FROM part a WHERE batch=? ORDER BY a.id''',job):
        item=json.loads(p)
        if item['segment']>1:
            item['previous']=f'P{pid-1}'
        if more:
            item['next_part']=f'P{pid+1}'
        parts.append(item)
    return {'source':meta(db)['source'],'batch':job[0],'parts':parts}


def field(s, size):
    check(isinstance(s,str) and 0<len(s.strip())<=size,'结果字段缺失或过长')
    return clean(s.strip())


def submit(db, result):
    db.execute('BEGIN IMMEDIATE')
    check(result.get('source')==meta(db)['source'],'结果属于其他文件')
    job=result['batch']
    check(type(job) is int,'批号应为整数')
    current=db.execute('SELECT state,digest FROM job WHERE id=?',(job,)).fetchone()
    check(current,'批次不存在')
    import hashlib
    digest=hashlib.sha256(dump(result).encode()).hexdigest()
    if current==('done',digest):
        return {'saved':job,'duplicate':True}
    check(current[0]=='pending','已完成批次不可覆盖，失败批次需先 retry')
    parts=dict(db.execute('SELECT id,payload FROM part WHERE batch=?',(job,)))
    actual={f'P{k}':k for k in parts}
    for r in result['reviews']:
        pid=actual.pop(r['part'],None)
        check(pid,'片段重复或不属于该批次')
        messages={m['id']:m for m in json.loads(parts[pid])['messages']}
        check(r['answer'] in STATES,'答复判断取值无效')
        check(type(r['topics']) is list and len(r['topics'])<=12,'主题须为数组，最多 12 个')
        topics=list(dict.fromkeys(field(t,50) for t in r['topics']))
        check(topics or r['answer'] in ('无法判断','无实质问题'),'有实质问题时请给主题')
        evidence=[]
        check(1<=len(r['evidence'])<=6,'每段须引用 1–6 条证据')
        for e in r['evidence']:
            msg=messages.get(e['id'])
            quote=e['quote']
            check(msg and isinstance(quote,str) and quote.strip() and len(quote)<=120 and
                  quote in msg['text'],'引用与当前片段的消息原文或编号不符')
            evidence.append({'id':e['id'],'role':msg['role'],'quote':quote})
        if r['answer']=='未见回复':
            check(not any(m['role']=='seller' for m in messages.values()),'片段包含店铺发言，请核实后再判断')
        roles={v['role'] for v in evidence}
        if topics:
            check('buyer' in roles,'买家问题需要买家原句')
        if r['answer'] not in ('无法判断','无实质问题','未见回复'):
            check('seller' in roles,'判断答复需要店铺侧原句')
        review=dict(topics=topics,answer=r['answer'],evidence=evidence,observation=field(r['observation'],300))
        for k in ('action','reply','owner','check'):
            if r.get(k):
                review[k]=field(r[k],400)
        db.execute('UPDATE part SET result=? WHERE id=?',(dump(review),pid))
    check(not actual,'漏掉片段，整批未保存')
    db.execute("UPDATE job SET state='done',digest=?,error=NULL WHERE id=?",(digest,job))
    db.commit()
    return {'saved':job}


def run(args):
    work=args.work
    if args.action=='prepare':
        return prepare(args.file,work,args.chars,args.max_parts)
    db=connect(work/'review.sqlite3')
    try:
        with db:
            if args.action=='view':
                return view(db,args.part)
            if args.action=='next':
                return next_batch(db)
            if args.action=='submit':
                return submit(db,json.loads(args.file.read_bytes()))
            if args.action=='fail':
                check(db.execute("UPDATE job SET state='failed',error=? WHERE id=? AND state='pending'",
                                 (field(args.reason,180),args.batch)).rowcount,'批次不存在或已处理')
            if args.action=='retry':
                db.execute("UPDATE job SET state='pending',error=NULL WHERE state='failed' AND (? IS NULL OR id=?)",
                           (args.batch,args.batch))
            if args.action=='report':
                from render import report
                db.execute('BEGIN')
                return report(db,progress(db),work,args.partial)
            value=progress(db)
            value['errors']=db.execute('SELECT id,error FROM job WHERE state="failed" LIMIT 30').fetchall()
            return value
    finally:
        db.close()


def main():
    parser=argparse.ArgumentParser(description='客服聊天记录分析 V16')
    parser.add_argument('--work',type=Path,required=True,help='用户可写的本机专用进度目录')
    commands=parser.add_subparsers(dest='action',required=True)
    p=commands.add_parser('prepare')
    p.add_argument('file',type=Path)
    p.add_argument('--chars',type=int,default=12000)
    p.add_argument('--max-parts',type=int,default=20)
    for name in ['status','next']:
        commands.add_parser(name)
    commands.add_parser('view').add_argument('part')
    commands.add_parser('submit').add_argument('file',type=Path)
    p=commands.add_parser('fail')
    p.add_argument('batch',type=int)
    p.add_argument('reason')
    commands.add_parser('retry').add_argument('batch',type=int,nargs='?')
    commands.add_parser('report').add_argument('--partial',action='store_true')
    try:
        print(dump(run(parser.parse_args())))
    except Exception as exc:
        print(dump({'error':str(exc)[:300] or type(exc).__name__}),file=sys.stderr)
        return 1
    return 0


if __name__=='__main__':
    for stream in (sys.stdout,sys.stderr):
        if hasattr(stream,'reconfigure'):
            stream.reconfigure(encoding='utf-8')
    sys.exit(main())
