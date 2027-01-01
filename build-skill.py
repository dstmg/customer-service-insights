"""Build only the public V16 skill. No user work directories or chat files."""
from pathlib import Path
import hashlib
import zipfile

root=Path(__file__).resolve().parent
skill=root/'客服聊天分析Skill'
archive=root/'downloads/customer-chat-review-v16.zip'
names=['SKILL.md','assets/report.html','scripts/review.py','scripts/sources.py','scripts/render.py']
names+=['references/'+f+'.md' for f in ['actions-and-writing','analysis-methods','case-diagnosis',
       'category-discovery','large-batches','report-brand','workbench-data']]
with zipfile.ZipFile(archive,'w',compression=zipfile.ZIP_DEFLATED) as z:
    for name in names:
        entry=zipfile.ZipInfo('customer-chat-review/'+name,(2026,12,12,0,0,0))
        entry.create_system=3
        entry.external_attr=0o100644<<16
        z.writestr(entry,(skill/name).read_bytes(),compress_type=zipfile.ZIP_DEFLATED)
with zipfile.ZipFile(archive) as z:
    assert len(z.namelist())==len(names) and z.testzip() is None
    assert all(z.read('customer-chat-review/'+n)==(skill/n).read_bytes() for n in names)
print(archive.name,len(names),hashlib.sha256(archive.read_bytes()).hexdigest())
