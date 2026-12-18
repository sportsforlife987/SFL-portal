import zipfile,json,pathlib
root=pathlib.Path("backend/data")
names=set()
for base in [".","companion","output/qr-tools"]:
 for path,p in json.load(open(base+"/package-lock.json",encoding="utf8"))["packages"].items():
  if path:names.add(p.get("name",path.split("node_modules/")[-1]))
matches=[]
with zipfile.ZipFile(root/"npm-osv.zip") as z:
 for entry in z.namelist():
  doc=json.loads(z.read(entry))
  if doc.get("withdrawn"): continue
  for a in doc.get("affected",[]):
   p=a.get("package",{})
   if p.get("ecosystem")=="npm" and p.get("name") in names:
    matches.append([doc["id"],p["name"],a.get("versions",[]),a.get("ranges",[]),doc.get("database_specific",{}).get("severity")])
(root/"osv-relevant.json").write_text(json.dumps(matches),encoding="utf8")
print(len(names),len(matches))
