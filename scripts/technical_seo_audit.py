#!/usr/bin/env python3
"""Read-only, polite technical SEO crawler for ProCalculation public pages."""
import json, os, re, time
from datetime import datetime, timezone
from html.parser import HTMLParser
from urllib.error import HTTPError, URLError
from urllib.parse import urljoin, urlparse, urldefrag
from urllib.request import Request, urlopen
from urllib.robotparser import RobotFileParser
import xml.etree.ElementTree as ET

BASE = os.environ.get("SEO_SITE_URL", "https://procalculation.io").rstrip("/")
HOST = urlparse(BASE).netloc.lower()
MAX_PAGES = int(os.environ.get("SEO_MAX_PAGES", "300"))
UA = "ProCalculation-TechnicalSEO-Audit/1.0 (+https://procalculation.io)"
TIMEOUT = 18

class PageParser(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title = ""; self.in_title = False; self.description = ""; self.robots = ""
        self.canonical = ""; self.h1 = []; self.h2 = []; self.images = 0
        self.images_missing_alt = 0; self.links = []; self.structured_data = 0
    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "title": self.in_title = True
        elif tag == "meta":
            n = (a.get("name") or "").lower()
            if n == "description": self.description = a.get("content", "").strip()
            if n == "robots": self.robots = a.get("content", "").strip()
        elif tag == "link" and "canonical" in (a.get("rel") or "").lower().split():
            self.canonical = a.get("href", "").strip()
        elif tag == "h1": self.h1.append("")
        elif tag == "h2": self.h2.append("")
        elif tag == "img":
            self.images += 1
            if "alt" not in a: self.images_missing_alt += 1
        elif tag == "a" and a.get("href"): self.links.append(a["href"])
        elif tag == "script" and a.get("type","").lower() == "application/ld+json": self.structured_data += 1
    def handle_endtag(self, tag):
        if tag == "title": self.in_title = False
    def handle_data(self, data):
        if self.in_title: self.title += data.strip() + " "
        # H1/H2 text is best-effort; presence is independently checked.
        if self.h1 and not self.h1[-1]: self.h1[-1] = data.strip()
        if self.h2 and not self.h2[-1]: self.h2[-1] = data.strip()

def fetch(url):
    req = Request(url, headers={"User-Agent": UA, "Accept": "text/html,application/xml;q=0.9,*/*;q=0.5"})
    try:
        with urlopen(req, timeout=TIMEOUT) as res:
            data = res.read(2_000_001)
            return res.status, res.geturl(), res.headers.get("Content-Type",""), data[:2_000_000]
    except HTTPError as e:
        return e.code, e.geturl(), e.headers.get("Content-Type",""), b""
    except Exception as e:
        return 0, url, "", str(e).encode("utf-8", "replace")

def allowed(url, robots):
    try: return robots.can_fetch(UA, url)
    except Exception: return True

def discover_sitemaps(robots):
    candidates = [BASE + "/sitemap_index.xml", BASE + "/sitemap.xml"]
    rp_status, _, _, rp_data = fetch(BASE + "/robots.txt")
    if rp_status == 200:
        for line in rp_data.decode("utf-8","replace").splitlines():
            if line.lower().startswith("sitemap:"): candidates.insert(0, line.split(":",1)[1].strip())
    urls=[]; seen=set(); queue=list(dict.fromkeys(candidates))
    while queue and len(urls)<MAX_PAGES:
        sm=queue.pop(0)
        if sm in seen: continue
        seen.add(sm)
        status, final, ctype, data=fetch(sm)
        if status != 200 or b"<" not in data[:100]: continue
        try: root=ET.fromstring(data)
        except ET.ParseError: continue
        for node in root.iter():
            if node.tag.rsplit("}",1)[-1] == "loc" and node.text:
                loc=node.text.strip()
                if urlparse(loc).netloc.lower() == HOST:
                    if loc.lower().endswith(".xml"): queue.append(loc)
                    else: urls.append(loc)
    return list(dict.fromkeys(urls))[:MAX_PAGES]

def issue(out, severity, code, message):
    out.append({"severity":severity,"code":code,"message":message})

def main():
    rp=RobotFileParser(); rp.set_url(BASE+"/robots.txt")
    try: rp.read()
    except Exception: pass
    urls=discover_sitemaps(rp)
    if not urls: urls=[BASE+"/"]
    pages=[]; issues=[]
    for n,url in enumerate(urls):
        if not allowed(url,rp):
            pages.append({"url":url,"status":"blocked_by_robots","issues":[]}); continue
        status, final, ctype, body=fetch(url)
        row={"url":url,"final_url":final,"status_code":status,"content_type":ctype.split(";")[0],"title":"","title_length":0,"meta_description":"","description_length":0,"canonical":"","h1_count":0,"h2_count":0,"images":0,"images_missing_alt":0,"internal_links":0,"structured_data_blocks":0,"issues":[]}
        local=[]
        if status == 0 or status >= 400:
            issue(local,"error","http_error", "Page could not be retrieved (HTTP "+str(status)+").")
        elif "text/html" not in ctype.lower():
            issue(local,"warning","not_html","Sitemap URL did not return HTML.")
        else:
            p=PageParser()
            try: p.feed(body.decode("utf-8","replace"))
            except Exception: pass
            row.update(title=p.title.strip(),title_length=len(p.title.strip()),meta_description=p.description,description_length=len(p.description),canonical=urljoin(final,p.canonical) if p.canonical else "",h1_count=sum(bool(x) for x in p.h1),h2_count=sum(bool(x) for x in p.h2),images=p.images,images_missing_alt=p.images_missing_alt,structured_data_blocks=p.structured_data)
            row["internal_links"]=sum(1 for h in p.links if urlparse(urljoin(final,h)).netloc.lower()==HOST)
            if not row["title"]: issue(local,"error","missing_title","Missing page title.")
            elif row["title_length"]>60: issue(local,"warning","long_title","Title is longer than 60 characters.")
            elif row["title_length"]<20: issue(local,"warning","short_title","Title is shorter than 20 characters.")
            if not row["meta_description"]: issue(local,"warning","missing_meta_description","Missing meta description.")
            elif row["description_length"]>160: issue(local,"warning","long_meta_description","Meta description is longer than 160 characters.")
            if not row["canonical"]: issue(local,"warning","missing_canonical","No canonical link was detected.")
            if row["h1_count"]==0: issue(local,"warning","missing_h1","No H1 heading was detected.")
            elif row["h1_count"]>1: issue(local,"warning","multiple_h1","More than one H1 heading was detected.")
            if row["images_missing_alt"]: issue(local,"warning","images_missing_alt",str(row["images_missing_alt"])+" image(s) are missing an alt attribute.")
            if p.robots and "noindex" in p.robots.lower(): issue(local,"warning","noindex","Page declares noindex in its meta robots directive.")
            if row["structured_data_blocks"]==0: issue(local,"info","no_json_ld","No JSON-LD structured data block was detected.")
        row["issues"]=local; pages.append(row)
        time.sleep(0.25)
    for page in pages:
        for item in page["issues"]:
            issues.append({"url":page["url"],**item})
    counts={k:sum(1 for i in issues if i["severity"]==k) for k in ("error","warning","info")}
    report={"site":BASE,"generated_at":datetime.now(timezone.utc).isoformat(),"crawler_version":"1.0.0","pages_discovered":len(urls),"pages_crawled":sum(1 for p in pages if isinstance(p.get("status_code"),int) and p["status_code"]>0),"issues_summary":counts,"issue_count":len(issues),"pages":pages,"issues":issues,"limitations":["Read-only public-page audit; no WordPress data is changed.","Crawl is limited to URLs discovered in the public sitemap, up to "+str(MAX_PAGES)+" pages.","This audit does not measure Core Web Vitals, rankings, backlinks, or Google indexing status.","Title and description length thresholds are heuristic, not Google ranking rules."]}
    os.makedirs("seo-data",exist_ok=True)
    with open("seo-data/latest.json","w",encoding="utf-8") as f: json.dump(report,f,ensure_ascii=False,indent=2)
    print("Crawled",report["pages_crawled"],"pages; issues:",counts)

if __name__=="__main__": main()
