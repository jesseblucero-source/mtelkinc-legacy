"""Package the retained public site with gated private application-mail functions."""
from pathlib import Path
import argparse,datetime,hashlib,json,os,shutil,urllib.request

parser=argparse.ArgumentParser()
parser.add_argument('--stage-disabled',action='store_true',help='Stage infrastructure only; production APPLICATION_MAIL_ENABLED must remain false.')
args=parser.parse_args()
root=Path(__file__).resolve().parents[1]
catalog=json.loads((root/'content/source/store-products.json').read_text())
policy=json.loads((root/'content/public-authority.json').read_text())
age=(datetime.datetime.now(datetime.timezone.utc).date()-datetime.date.fromisoformat(catalog['captured_on'])).days
assert 0<=age<=policy['catalog_max_age_days_at_publish'],'Refresh and review the public Ecwid catalog before publishing stale product guides.'
if args.stage_disabled:
 assert os.environ.get('APPLICATION_MAIL_ENABLED')!='true','Refusing disabled staging while sending is enabled.'
else:
 assert os.environ.get('APPLICATION_MAIL_ENABLED')=='true','Verify the company mailbox, then explicitly enable production sending.'
 token=os.environ.get('APPLICATION_MAIL_ADMIN_TOKEN')
 if not token or len(token)<43:
  credential=Path(os.environ.get('APPLICATION_MAIL_ADMIN_TOKEN_FILE',str(root/'.netlify/application-mail-admin-token')))
  assert credential.is_file()and credential.stat().st_mode&0o077==0,'Missing owner-only operations credential.'
  token=credential.read_text().strip()
 assert len(token)>=43,'Missing private operations credential.'
 request=urllib.request.Request('https://www.mtelkinc.com/.netlify/functions/application-mail-admin',data=b'{"action":"verify-connection"}',headers={'Content-Type':'application/json','Authorization':'Bearer '+token},method='POST')
 class NoRedirect(urllib.request.HTTPRedirectHandler):
  def redirect_request(self,*arguments,**keywords):return None
 try:
  with urllib.request.build_opener(NoRedirect()).open(request,timeout=55)as response:verified=json.load(response)
 except Exception:raise SystemExit('Hosted SMTP connection was not verified. No email was sent and credentials were not printed.')from None
 assert verified.get('status')=='verified'and verified.get('emailsSent')==0 and verified.get('deployID'),'Hosted SMTP authentication has not been proven.'

for lang in ['', 'fr','es','de']:
 route='dealer-application'+(''if not lang else '-'+lang)
 page=(root/'dist'/lang/'dealer-application/index.html').read_text()
 assert f'name="application_form" value="{route}"' in page,'Deploy explicit application routing before enabling events.'
 assert 'data-dealer-received' in (root/'dist'/lang/'dealer-application/received/index.html').read_text()

release=root/'releases/application-mail';release.mkdir(parents=True,exist_ok=True)
marker=release/'.mtelk-application-mail-release'
if (release/'public').exists():
 assert marker.is_file(),'Refusing to replace an unknown directory.'
 shutil.rmtree(release/'public')
marker.write_text('MT E.L.K., INC. application mail release\n')
shutil.copytree(root/'dist',release/'public')
retired=release/'netlify/functions/application-notification.mts'
if retired.exists():retired.unlink()
for folder,names in {
 'netlify/functions':['submission-created.mts','application-mail-admin.mts'],
 'netlify/lib':['application-event.mjs','application-notification.mjs','application-delivery.mjs','application-mail-admin.mjs','application-mail-store.mjs','application-mail-preflight.mjs'],
 'content':['dealer-application.json'],
}.items():
 dest=release/folder;dest.mkdir(parents=True,exist_ok=True)
 for name in names:shutil.copy2(root/folder/name,dest/name)
for name in ['package.json','pnpm-lock.yaml']:shutil.copy2(root/name,release/name)
(release/'pnpm-workspace.yaml').write_text('packages: []\n')
link=release/'node_modules'
# Dependency tracing must stay inside the deploy base. An outside node_modules
# symlink can produce a successful deploy whose runtime packages are missing.
# Install the locked production dependencies inside this wrapper before deploy.
if link.is_symlink():link.unlink()
(release/'netlify.toml').write_text('[build]\n  publish = "public"\n  command = "node verify-package.mjs"\n[functions]\n  directory = "netlify/functions"\n  node_bundler = "esbuild"\n')
files=[{'path':str(p.relative_to(release/'public')),'sha256':hashlib.sha256(p.read_bytes()).hexdigest(),'bytes':p.stat().st_size} for p in sorted((release/'public').rglob('*')) if p.is_file()]
assert all(not entry['path'].startswith(('netlify/','content/','scripts/','.env')) for entry in files)
proof={'scope':'MT E.L.K., INC. retained public website with private application mail infrastructure.',
 'mode':'disabled-staging'if args.stage_disabled else 'smtp-preflight-passed',
 'inbox_delivery_verified':False,'public_files':files,'function_names':['submission-created','application-mail-admin']}
(release/'manifest.json').write_text(json.dumps(proof,indent=2)+'\n')
(release/'verify-package.mjs').write_text('''import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const manifest = JSON.parse(readFileSync('manifest.json', 'utf8'));
for (const file of manifest.public_files) {
  const bytes = readFileSync('public/' + file.path);
  assert.equal(bytes.length, file.bytes);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256);
}
if (manifest.mode === 'disabled-staging') assert.notEqual(process.env.APPLICATION_MAIL_ENABLED, 'true');
console.log('Verified retained public artifacts; company sender activation remains separately gated.');
''')
print(json.dumps({'release':str(release),'mode':proof['mode'],'public_file_count':len(files),'functions':proof['function_names'],'inbox_delivery_verified':False}))
