"""Offline synthetic ZIP benchmark. No real chats, API calls or model verdicts."""
import argparse
import json
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

PAGES='reception transaction lost quality product after_sale'.split()


def make(path,n=2,width=0,method=zipfile.ZIP_DEFLATED,corrupt='',pages=PAGES):
    with zipfile.ZipFile(path,'w',method) as z:
        for page in pages:
            prefix=page+'/sycm_'+page+'_'
            m=dict(page_key=page,shop_id='mock',query_start_date='2026-01-01',
                   query_end_date='2026-01-31',platform_record_count=n,complete=True,
                   saved_consultation_count=n,unique_chat_count=n,saved_message_count=n*10)
            if page=='lost':
                if corrupt=='shop':m['shop_id']='other'
                if corrupt=='missing':m['saved_message_count']+=1
            z.writestr(prefix+'export_manifest_x.json',json.dumps(m))
            r='明细记录ID,聊天键,采集状态,开始时间,客服显示名,买家匿名ID,商品ID,商品标题,一级原因,支付状态,评价分数,实际退款金额,订单ID\n'
            s='聊天键,消息数\n'
            keys=[]
            for i in range(n):
                k=f'{page}-{i}' if width else f'common-{i}'
                keys.append(k)
                r+=f'r{i},{k},success,2026-01-02 {10+i%2}:00:00,客服{i%2},u{i},sku{i%3},商品{i%3},尺寸不合适,已支付,满意,42.5,o{i}\n'
                s+=f'{k},10\n'
            z.writestr(prefix+'records_x.csv',r)
            z.writestr(prefix+'chat_sessions_x.csv',s)
            with z.open(prefix+'messages_x.jsonl','w') as out:
                for k in keys:
                    for j in range(10):
                        msg=dict(chat_key=k,global_message_id=str(j),timestamp=f'2026-01-02 10:{j:02}:00',
                                 sender_role='buyer' if j%2==0 else 'seller',staff_display_name='客服0',
                                 text='能发货吗？' if j%2==0 else '我帮您查下',extra='')
                        if corrupt=='conflict' and page=='lost':msg['text']='冲突'
                        line=json.dumps(msg,ensure_ascii=False).encode()
                        out.write(line[:-2]+b'x'*max(0,width-len(line))+b'"}\n')


def stress(script):
    with tempfile.TemporaryDirectory() as tmp:
        root=Path(tmp)
        path=root/'demo.zip'
        make(path,4050,4330,zipfile.ZIP_STORED)
        size=path.stat().st_size
        assert 1000*2**20<size<2**30
        def run(*args):
            return json.loads(subprocess.check_output([sys.executable,'-B',str(script),'--work',str(root/'job'),*args]))
        status=run('prepare',str(path))
        assert status['sessions']==status['readable']==24300 and status['messages']==243000
        assert len(status['pages'])==6 and status['reviewed']==0
        first=run('next')
        run('fail','1','模拟中断')
        assert run('next')['batch']==2
        run('retry')
        assert run('next')==first
        assert run('prepare',str(path))==status
        out=run('report','--partial')
        print(json.dumps(dict(bytes=size,sessions=status['sessions'],messages=status['messages'],
                              batches=status['original_batches'],reviewed=status['reviewed'],
                              resumed=True,report=Path(out['report']).stat().st_size)))


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('script',type=Path)
    stress(parser.parse_args().script)
