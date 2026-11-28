"""Read-only XLSX extraction. Values are written privately, never printed."""
import argparse, json, os, posixpath, zipfile
from decimal import Decimal, InvalidOperation
from pathlib import Path
import xml.etree.ElementTree as E
parser=argparse.ArgumentParser();parser.add_argument('--file',required=True);parser.add_argument('--expected-count',type=int,default=128);parser.add_argument('--output',default='.qa-artifacts/private/official-google-current-128.json');args=parser.parse_args()
root=Path(__file__).resolve().parent.parent;private=(root/'.qa-artifacts/private').resolve();output=(root/args.output).resolve()
if not output.is_relative_to(private):raise SystemExit('Output must stay inside .qa-artifacts/private/.')
n={'m':'http://schemas.openxmlformats.org/spreadsheetml/2006/main','r':'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}
with zipfile.ZipFile(args.file) as z:
 strings=[]
 if 'xl/sharedStrings.xml' in z.namelist():strings=[''.join(t.text or '' for t in si.findall('.//m:t',n)) for si in E.fromstring(z.read('xl/sharedStrings.xml')).findall('m:si',n)]
 rels={r.get('Id'):r.get('Target') for r in E.fromstring(z.read('xl/_rels/workbook.xml.rels'))}
 sheet=next((s for s in E.fromstring(z.read('xl/workbook.xml')).findall('m:sheets/m:sheet',n) if s.get('name')=='Invités'),None)
 if sheet is None:raise SystemExit('Exact Invités tab missing.')
 target=rels[sheet.get('{'+n['r']+'}id')];target=target.lstrip('/') if target.startswith('/') else posixpath.normpath('xl/'+target);data=[]
 for row in E.fromstring(z.read(target)).findall('m:sheetData/m:row',n):
  values=['']*7
  for cell in row.findall('m:c',n):
   letters=''.join(c for c in cell.get('r') if c.isalpha());index=0
   for c in letters:index=index*26+ord(c)-64
   if not 1<=index<=7:continue
   v=cell.find('m:v',n);value=v.text if v is not None and v.text else ''.join(t.text or '' for t in cell.findall('.//m:t',n))
   if cell.get('t')=='s' and value:value=strings[int(value)]
   elif cell.get('t')=='b':value=value=='1'
   elif index==5 and value and cell.get('t') in (None,'n'):
    try:
     numeric=Decimal(value)
     if numeric!=numeric.to_integral_value() or numeric<=0 or numeric>9007199254740991:raise SystemExit('Phone numeric cell is not an exact safe positive integer.')
     value=format(numeric,'f').split('.')[0]
     if len(value)>9:value='+'+value
    except InvalidOperation:raise SystemExit('Invalid phone numeric cell; value redacted.')
   values[index-1]=value
  if any(v!='' for v in values):data.append(values)
 if not data or data[0]!=['guest_id','official_name','confirmed_name','aliases','telephone','verification_mode','authorized']:raise SystemExit('Seven-column header mismatch. No test data written.')
 ids=[r[0] for r in data[1:]]
 if not 1<=args.expected_count<=10000 or len(ids)!=args.expected_count or len(set(ids))!=args.expected_count:raise SystemExit('Expected unique official identity count mismatch; stop for review.')
output.parent.mkdir(parents=True,exist_ok=True);output.write_text(json.dumps(data,ensure_ascii=False,indent=2),encoding='utf-8');os.chmod(output,0o600)
special=[r for r in data[1:] if r[5] in ('name_phone','phone')];phones=[r for r in special if r[4]]
print(json.dumps({'records':len(ids),'special_cases':len(special),'special_phones_present':len(phones),'special_phones_missing':len(special)-len(phones),'phone_entries':[{'guest_id':r[0],'mode':r[5]} for r in phones],'phone_values_redacted':True}))
