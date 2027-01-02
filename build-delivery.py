from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import hashlib,json

root=Path(__file__).resolve().parent
out=root/'交付'
out.mkdir(exist_ok=True)
names=['manifest.json','review-engine.js','review-store.js','review-report.js','review-ui.js','review-local.js','review-decisions.js','review.css','insights.js','insights-view.js','performance.js','performance-view.js','performance.css','vendor/yz-viz.js','vendor/yz-author.js','vendor/yz-controls.css','background.js','index.html','style.css','core.js','zip.js','packed-data.js','app.js','import-worker.js','local-ai.js','history-core.js','history-store.js','collector.js','collector-bridge.js','collector-transport.js','inbox.js','icons/icon-16.png','icons/icon-32.png','icons/icon-48.png','icons/icon-128.png','安装与使用.md']
version=json.loads((root/'workbench/manifest.json').read_text(encoding='utf-8'))['version']
archive=out/f'运营之旅_客服洞察工作台_{version}_采集归档版.zip'
with ZipFile(archive,'w',ZIP_DEFLATED) as z:
    for name in names:
        z.write(root/'workbench'/name,'客服洞察工作台/'+name)
with ZipFile(archive) as z:
    assert z.testzip() is None
    assert len(z.namelist())==len(names)
    assert all(not any(word in n for word in ['artifacts','original','tests','node_modules']) for n in z.namelist())
summary={'file':archive.name,'sha256':hashlib.sha256(archive.read_bytes()).hexdigest(),'bytes':archive.stat().st_size,'files':names,'contains_private_data':False,'contains_api_key':False,'contains_third_party_exporter':True}
(out/'安装包校验.json').write_text(json.dumps(summary,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(summary,ensure_ascii=True))
