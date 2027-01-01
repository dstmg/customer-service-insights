"""Run with python -B tests/review_test.py [path-to-unpacked-review.py]."""
import json
import subprocess
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from review_stress import make

SCRIPT=Path(sys.argv.pop(1)) if len(sys.argv)>1 else Path(__file__).resolve().parents[1]/'客服聊天分析Skill/scripts/review.py'


def example(batch):
    reviews=[]
    for p in batch['parts']:
        buyer=p['messages'][0]
        reviews.append(dict(part=p['part'],topics=['发货时间'],answer='无法判断',
                            observation='买家问能否发货。',action='确认仓库截单时间。',
                            reply='请稍等，我先核对一下。',evidence=[dict(id=buyer['id'],quote=buyer['text'][:15])]))
    return dict(source=batch['source'],batch=batch['batch'],reviews=reviews)


class Test(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name)
        self.src=self.root/'测试 ZIP.zip'
        self.work=self.root/'进度'

    def cli(self,*args,error=False):
        call=subprocess.run([sys.executable,'-B',SCRIPT,'--work',self.work,*args],capture_output=True)
        if error:
            self.assertNotEqual(call.returncode,0)
            return json.loads(call.stderr)['error']
        self.assertEqual(call.returncode,0,call.stderr.decode('utf-8','replace'))
        return json.loads(call.stdout)

    def send(self,packet,error=False):
        path=self.root/'result.json'
        path.write_text(json.dumps(packet),encoding='utf8')
        return self.cli('submit',path,error=error)

    def test_six(self):
        make(self.src)
        s=self.cli('prepare',self.src)
        self.assertEqual((len(s['pages']),s['sessions'],s['readable'],s['messages']),(6,2,2,20))
        batch=self.cli('next')
        result=example(batch)
        self.send(result)
        self.assertTrue(self.send(result)['duplicate'])
        self.assertIsNone(self.cli('next')['next'])
        html=Path(self.cli('report')['report']).read_text(encoding='utf8')
        for label in ['流失会话涉及哪些商品','有实际退款金额的商品','一天里什么时候咨询多','各客服接待买家','2 / 2','原话和改法']:
            self.assertIn(label,html)
        self.assertNotIn('src="report-data.js"',html)

    def test_bad_packages(self):
        for corrupt in ('shop','missing','conflict'):
            make(self.src,corrupt=corrupt)
            self.cli('prepare',self.src,error=True)
            self.assertFalse((self.work/'review.sqlite3').exists())
        with zipfile.ZipFile(self.src,'w') as z:
            z.writestr('../danger','x')
        self.cli('prepare',self.src,error=True)
        self.assertFalse((self.root/'danger').exists())

    def test_atomic(self):
        make(self.src)
        self.cli('prepare',self.src)
        batch=self.cli('next')
        for problem in ['missing','fakequote','wrongpart','other','role','duplicate']:
            result=example(batch)
            last=result['reviews'][-1]
            if problem=='missing':result['reviews'].pop()
            if problem=='fakequote':last['evidence'][0]['quote']='凭空捏造'
            if problem=='wrongpart':last['evidence'][0]['id']='M987.1'
            if problem=='other':result['source']='other'
            if problem=='role':last['answer']='答到点'
            if problem=='duplicate':result['reviews'].append(last)
            self.send(result,error=True)
            self.assertEqual(self.cli('next'),batch)
        self.assertEqual(self.cli('status')['reviewed'],0)

    def test_resume(self):
        make(self.src,n=3)
        self.cli('prepare',self.src,'--max-parts','1')
        self.send(example(self.cli('next')))
        second=self.cli('next')
        self.cli('fail','2','模拟失败')
        self.assertEqual(self.cli('next')['batch'],3)
        self.send(example(self.cli('next')))
        self.assertEqual(self.cli('prepare',self.src)['failed'],1)
        self.assertIn('待处理',self.cli('report',error=True))
        r=self.cli('report','--partial')
        self.assertEqual(r['reviewed'],2)
        self.assertFalse(r['complete'])
        self.cli('retry','2')
        self.assertEqual(self.cli('next'),second)
        self.send(example(second))
        self.assertEqual(self.cli('report')['reviewed'],3)
        make(self.src,n=4)
        self.cli('prepare',self.src,error=True)
        self.assertEqual(self.cli('status')['reviewed'],3)

    def test_json_long(self):
        path=self.root/'data.json'
        text='长消息🙂\n'*1600+'结束'
        doc=dict(format='journey-local-ai-task',version=2,task_id='demo',
                 coverage=dict(chats=1,batches=1,total_with_messages=99),
                 batches=[dict(batch_id='b',input=dict(conversations=[
                     dict(id='one',truncated=True,messages=[dict(role='buyer',id='m',text=text)])]))])
        path.write_text(json.dumps(doc),encoding='utf8')
        s=self.cli('prepare',path,'--chars','2500','--max-parts','1')
        self.assertGreater(s['parts'],1)
        self.assertEqual(s['truncated'],1)
        self.assertEqual(s['original'],99)
        full=''
        while True:
            batch=self.cli('next')
            if batch.get('next',True) is None:break
            self.assertEqual(self.cli('status')['reviewed'],0)
            piece=batch['parts'][0]
            if 'next_part' in piece:
                self.assertEqual(self.cli('view',piece['next_part'])['segment'],piece['segment']+1)
            full+=''.join(m['text'] for m in piece['messages'])
            self.send(example(batch))
        self.assertEqual(full,text)
        self.assertEqual(self.cli('report')['reviewed'],1)

    def test_redaction_and_escaping(self):
        path=self.root/'data.json'
        user='手机号13812345678 地址:测试街道\n</script><script>window.bad=1</script>'
        doc=dict(format='journey-local-ai-task',version=2,batches=[dict(batch_id='b',input=dict(
             conversations=[dict(id='C1',messages=[dict(role='buyer',id='m',text=user)])]))])
        path.write_text(json.dumps(doc),encoding='utf8')
        self.cli('prepare',path)
        batch=self.cli('next')
        self.assertNotIn('13812345678',str(batch))
        self.assertNotIn('测试街道',str(batch))
        result=example(batch)
        result['reviews'][0]['observation']=user
        self.send(result)
        html=Path(self.cli('report')['report']).read_text(encoding='utf8')
        self.assertNotIn('13812345678',html)
        self.assertNotIn('<script>window.bad',html)

    def test_empty_and_missing(self):
        make(self.src,n=0,pages=['product'])
        s=self.cli('prepare',self.src)
        self.assertTrue(s['warnings'])
        self.assertEqual(s['readable'],0)
        html=Path(self.cli('report')['report']).read_text(encoding='utf8')
        self.assertIn('没有可读聊天',html)
        self.assertNotIn('"id":"reception"',html)


if __name__=='__main__':
    unittest.main(verbosity=2)
