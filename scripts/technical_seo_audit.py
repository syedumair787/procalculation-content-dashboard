#!/usr/bin/env python3
"""Polite, read-only public SEO crawler. Never writes to WordPress."""
import json, os, re, time
from collections import Counter, defaultdict, deque
from datetime import datetime, timezone
from html.parser import HTMLParser
from urllib.error import HTTPError
from urllib.parse import urljoin, urlparse, urldefrag
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET

BASE=os.environ.get("SEO_SITE_URL","https://procalculation.io").rstrip("/")
HOST=urlparse(BASE).netloc.lower()
MAX_PAGES=max(1,min(int(os.environ.get("SEO_MAX_PAGES","300")),1000))
UA="ProCalculation-TechnicalSEO-Audit/2.0 (+https://procalculation.io)"
TIMEOUT=18

class Parser(HTMLParser):
 def __init__(self):
  super().__init__(convert_charrefs=True)
  self.title=""; self.in_title=False; self.description=""; self.robots=""; self.canonical=""
  self.h1=[]; self.h2=[]; self.images=0; self.missing_alt=0; self.links=[]; self.hreflang=[]
  self.schema_types=[]; self.text=[]; self._heading=None; self.viewport=""; self.lang=""
 def handle_starttag(self,tag,attrs):
  a=dict(attrs)
  if tag=="html": self.lang=(a.get("lang") or "").strip()
  if tag=="title": self.in_title=True
  elif tag=="meta":
   n=(a.get("name") or "").lower()
   if n=="description": self.description=(a.get("content") or "").strip()
   if n=="robots": self.robots=(a.get("content") or "").strip()
   if n=="viewport": self.viewport=(a.get("content") or "").strip()
  elif tag=="link":
   rel=(a.get("rel") or "").lower().split()
   if "canonical" in rel: self.canonical=a.get("href","").strip()
   if "alternate" in rel and a.get("hreflang"): self.hreflang.append({"lang":a["hreflang"],"href":a.get("href","")})
  elif tag in ("h1","h2"):
   self._heading=tag
   (self.h1 if tag=="h1" else self.h2).append("")
  elif tag=="img":
   self.images+=1
   if "alt" not in a or not (a.get("alt") or "").strip(): self.missing_alt+=1
  elif tag=="a" and a.get("href"): self.links.append(a["href"])
  elif tag=="script" and (a.get("type") or "").lower()=="application/ld+json": self.schema_types.append("json-ld")
 def handle_endtag(self,tag):
  if tag=="title": self.in_title=False
  if tag==self._heading: self._heading=None
 def handle_data(self,data):
  value=data.strip()
  if self.in_title: self.title+=value+" "
  if self._heading and value:
   target=self.h1 if self._heading=="h1" else self.h2
   if target: target[-1]+=(" " if target[-1] else "")+value
  if value: self.text.append(value)

def fetch(url):
 req=Request(url,headers={"User-Agent":UA,"Accept":"text/html,application/xml;q=0.9,*/*;q=0.5"})
 try:
  with urlopen(req,timeout=TIMEOUT) as r:
   return r.status,r.geturl(),r.headers.get("Content-Type",""),r.read(2_000_000)
 except HTTPError as e: return e.code,e.geturl(),e.headers.get("Content-Type",""),b""
 except Exception as e: return 0,url,"",str(e).encode("utf-8","replace")

def issue(items,severity,code,message): items.append({"severity":severity,"code":code,"message":message})

def sitemap_urls():
 candidates=[BASE+"/sitemap_index.xml",BASE+"/sitemap.xml"]
 st,_,_,body=fetch(BASE+"/robots.txt")
 if st==200:
  for line in body.decode("utf-8","replace").splitlines():
   if line.lower().startswith("sitemap:"): candidates.insert(0,line.split(":",1)[1].strip())
 urls=[]; seen=set(); q=deque(dict.fromkeys(candidates))
 while q and len(urls)<MAX_PAGES:
  sm=q.popleft()
  if sm in seen: continue
  seen.add(sm); st,_,_,data=fetch(sm)
  if st!=200: continue
  try: root=ET.fromstring(data)
  except ET.ParseError: continue
  for node in root.iter():
   if node.tag.rsplit("}",1)[-1]=="loc" and node.text:
    loc=node.text.strip()
    if urlparse(loc).netloc.lower()==HOST:
     if urlparse(loc).path.lower().endswith(".xml"): q.append(loc)
     else: urls.append(loc)
 return list(dict.fromkeys(urls))[:MAX_PAGES]

def main():
 seed=sitemap_urls()
 if not seed: seed=[BASE+"/"]
 queue=deque(seed); queued=set(seed); pages=[]; page_by_url={}; internal_targets=set()
 while queue and len(pages)<MAX_PAGES:
  url=queue.popleft()
  if url in page_by_url: continue
  st,final,ctype,body=fetch(url)
  row={"url":url,"final_url":final,"status_code":st,"content_type":ctype.split(";")[0],"redirected":bool(final.rstrip("/")!=url.rstrip("/")),"title":"","title_length":0,"meta_description":"","description_length":0,"canonical":"","h1_count":0,"h2_count":0,"images":0,"images_missing_alt":0,"internal_links":0,"structured_data_blocks":0,"hreflang":[],"viewport":"","html_lang":"","internal_link_targets":[],"issues":[]}
  local=[]
  if st==0 or st>=400: issue(local,"error","http_error","Page could not be retrieved (HTTP "+str(st)+").")
  elif "text/html" in ctype.lower():
   p=Parser()
   try: p.feed(body.decode("utf-8","replace"))
   except Exception: pass
   title=p.title.strip()
   row.update(title=title,title_length=len(title),meta_description=p.description,description_length=len(p.description),canonical=urljoin(final,p.canonical) if p.canonical else "",h1_count=sum(bool(x.strip()) for x in p.h1),h2_count=sum(bool(x.strip()) for x in p.h2),images=p.images,images_missing_alt=p.missing_alt,structured_data_blocks=len(p.schema_types),hreflang=p.hreflang,viewport=p.viewport,html_lang=p.lang)
   if not title: issue(local,"error","missing_title","Missing page title.")
   elif len(title)>60: issue(local,"warning","long_title","Title is longer than 60 characters (heuristic).")
   elif len(title)<20: issue(local,"warning","short_title","Title is shorter than 20 characters (heuristic).")
   if not p.description: issue(local,"warning","missing_meta_description","Missing meta description.")
   elif len(p.description)>160: issue(local,"warning","long_meta_description","Meta description is longer than 160 characters (heuristic).")
   if not row["canonical"]: issue(local,"warning","missing_canonical","No canonical link was detected.")
   elif urlparse(row["canonical"]).netloc.lower()!=HOST: issue(local,"warning","external_canonical","Canonical points outside the site.")
   if row["h1_count"]==0: issue(local,"warning","missing_h1","No H1 heading was detected.")
   elif row["h1_count"]>1: issue(local,"warning","multiple_h1","More than one H1 heading was detected.")
   if row["images_missing_alt"]: issue(local,"warning","images_missing_alt",str(row["images_missing_alt"])+" image(s) have missing or empty alt text.")
   if "noindex" in (p.robots or "").lower(): issue(local,"warning","noindex","Page declares noindex in its meta robots directive.")
   if not p.schema_types: issue(local,"info","no_json_ld","No JSON-LD structured data block was detected.")
   if not p.viewport: issue(local,"warning","missing_viewport","No responsive viewport meta tag was detected.")
   if not p.lang: issue(local,"info","missing_html_lang","The HTML element has no lang attribute.")
   for href in p.links:
    absolute=urldefrag(urljoin(final,href))[0]
    parsed=urlparse(absolute)
    if parsed.scheme in ("http","https") and parsed.netloc.lower()==HOST:
     internal_targets.add(absolute); row["internal_links"]+=1; row["internal_link_targets"].append(absolute)
     if absolute not in queued and absolute not in page_by_url and len(queued)<MAX_PAGES*3:
      queue.append(absolute); queued.add(absolute)
  else: issue(local,"info","not_html","URL did not return HTML.")
  if row["redirected"]: issue(local,"info","redirect","URL redirects to "+final)
  row["issues"]=local; pages.append(row); page_by_url[url]=row
  time.sleep(0.2)
 # Detect repeated titles and descriptions across the crawled set.
 for field,code,label in (("title","duplicate_title","title"),("meta_description","duplicate_meta_description","meta description")):
  groups=defaultdict(list)
  for p in pages:
   v=(p.get(field) or "").strip().lower()
   if v: groups[v].append(p)
  for value,group in groups.items():
   if len(group)>1:
    for p in group: issue(p["issues"],"warning",code,"Duplicate "+label+" found on "+str(len(group))+" crawled pages.")
 # Check all internal destinations, including anchors stripped above, for broken links.
 checked={}
 for target in list(internal_targets)[:MAX_PAGES*4]:
  if target in page_by_url: checked[target]=page_by_url[target]["status_code"]; continue
  st,final,ctype,_=fetch(target); checked[target]=st
  time.sleep(0.1)
 for p in pages:
  page_broken=[{"url":u,"status_code":checked.get(u,0)} for u in p.get("internal_link_targets",[]) if not checked.get(u) or checked.get(u)>=400]
  if page_broken:
   issue(p["issues"],"error","broken_internal_link",str(len(page_broken))+" broken internal destination(s) linked from this page.")
   p["broken_internal_links"]=page_broken
  else: p["broken_internal_links"]=[]
 broken=[{"url":u,"status_code":st} for u,st in checked.items() if not st or st>=400]
 if broken:
  for p in pages:
   # Conservative aggregate because parser link provenance is not retained in the report.
   if any(x["url"] in internal_targets for x in broken):
    pass
 # Per-page issue collection and report.
 issues=[{"url":p["url"],**x} for p in pages for x in p["issues"]]
 counts={k:sum(1 for x in issues if x["severity"]==k) for k in ("error","warning","info")}
 report={"site":BASE,"generated_at":datetime.now(timezone.utc).isoformat(),"crawler_version":"2.1.0","pages_discovered":len(seed),"pages_crawled":len(pages),"internal_targets_checked":len(checked),"broken_internal_targets":broken,"issues_summary":counts,"issue_count":len(issues),"pages":pages,"issues":issues,"limitations":["Read-only public-page audit; no WordPress data is changed.","Crawl follows sitemap URLs and discovered same-host links, up to the configured page limit.","Internal target checks are capped and may include query variants.","Broken internal destinations are attributed to pages when their link targets were checked.","Responsive viewport and HTML language presence are checked; this does not validate mobile usability or translation quality.","Title and description length thresholds are heuristic, not Google ranking rules.","This crawler does not measure rankings, Core Web Vitals, backlinks, Google indexing or search demand."]}
 os.makedirs("seo-data",exist_ok=True)
 with open("seo-data/latest.json","w",encoding="utf-8") as f: json.dump(report,f,ensure_ascii=False,indent=2)
 print("Crawled",len(pages),"pages; checked",len(checked),"internal targets; broken:",len(broken),"issues:",counts)
if __name__=="__main__": main()
