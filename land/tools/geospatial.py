#!/usr/bin/env python3
"""Public-data geospatial screening. Never publish home coordinates or owner data."""
import hashlib, json, math, re, statistics, sys, time
from datetime import datetime, timezone
from pathlib import Path
import requests
from pyproj import Transformer
from shapely import make_valid
from shapely.geometry import Point, Polygon, LineString, shape, mapping, GeometryCollection
from shapely.ops import transform, unary_union

ROOT=Path(__file__).resolve().parents[1]
ACRE=4046.8564224
MILE=1609.344
P="https://feature.geographic.texas.gov/arcgis/rest/services/Parcels/stratmap_land_parcels_48_most_recent/MapServer/0"
F="https://hazards.fema.gov/arcgis/rest/services/public/NFHL/MapServer/28"
F_ALT="https://hazards.fema.gov/gis/nfhl/rest/services/public/NFHL/MapServer/28"
E="https://elevation.nationalmap.gov/arcgis/rest/services/3DEPElevation/ImageServer"
T="https://imagery.geoplatform.gov/iipp/rest/services/Vegetation/USFS_EDW_NLCD_TCC_CONUS/ImageServer"
W="https://services.twdb.texas.gov/arcgis/rest/services/Public/WellReports/FeatureServer/0"
H="https://hydro.nationalmap.gov/arcgis/rest/services/3DHP_all/MapServer"
ROUTE="https://routing.openstreetmap.de/routed-car"
ORIGIN=(-97.820289,30.505198) # City reference only. Never read a private home location.
TO_M=Transformer.from_crs(4326,3083,always_xy=True).transform
TO_LL=Transformer.from_crs(3083,4326,always_xy=True).transform
SESSION=requests.Session()
SESSION.headers.update({"User-Agent":"ZarzarLabs-Land-Screening/2.0 (public GIS research; weekly)"})
FIPS={"burnet":"48053","lampasas":"48281","milam":"48331","bastrop":"48021","bell":"48027","williamson":"48491","travis":"48453","coryell":"48099","lee":"48287","blanco":"48031","hays":"48209","caldwell":"48055","llano":"48299","san saba":"48411","gillespie":"48171","mason":"48319","falls":"48145","burleson":"48051"}
def now(): return datetime.now(timezone.utc).isoformat(timespec="seconds")
def signature(p):
    g=p.get("geo") or {}
    return hashlib.sha256(json.dumps([p.get("county"),p.get("parcelIds",[]),p.get("acres"),g.get("lat"),g.get("lng")],sort_keys=True).encode()).hexdigest()[:20]
def get(url, params=None, post=False):
    time.sleep(.3)
    r=(SESSION.post(url,data=params,timeout=(8,35)) if post else SESSION.get(url,params=params,timeout=(8,35)))
    r.raise_for_status()
    obj=r.json()
    if "error" in obj: raise ValueError("GIS API error: "+str(obj["error"].get("message","unknown"))[:180])
    if not isinstance(obj,dict): raise ValueError("Invalid service response")
    return obj
def esri_geometry(g):
    if not g: return None
    sr=g.get("spatialReference",{}); wkid=sr.get("latestWkid") or sr.get("wkid") or 4326
    def xy(a): return a[:2]
    if "rings" in g:
        result=GeometryCollection()
        # Esri rings can be exterior or holes; parity handles ring order and disjoint parts.
        for ring in g["rings"]:
            if len(ring)>=4:
                result=result.symmetric_difference(make_valid(Polygon([xy(a) for a in ring])))
    elif "paths" in g:
        result=unary_union([LineString([xy(a) for a in path]) for path in g["paths"] if len(path)>1])
    elif "x" in g and "y" in g: result=Point(g["x"],g["y"])
    else: return None
    if wkid!=4326:
        result=transform(Transformer.from_crs(3857 if wkid in (102100,102113) else wkid,4326,always_xy=True).transform,result)
    elif not result.is_empty and (abs(result.bounds[0])>180 or abs(result.bounds[1])>90):
        # A response without a reliable spatial reference must not be guessed.
        raise ValueError("Geometry coordinates not in requested WGS84")
    return mapping(result) if not result.is_empty else None
def esri_features(rows,sr=None):
    result=[]
    for f in rows:
        geom=f.get("geometry")
        if geom and sr and not geom.get("spatialReference"): geom={**geom,"spatialReference":sr}
        result.append({"type":"Feature","properties":f.get("attributes",{}),"geometry":esri_geometry(geom)})
    return result
def query(url,where="1=1",fields="",bounds=None):
    args={"where":where,"outFields":fields,"returnGeometry":"true","outSR":4326,"f":"json"}
    if bounds is not None:
        args.update(geometry=json.dumps(dict(zip(("xmin","ymin","xmax","ymax"),bounds))|{"spatialReference":{"wkid":4326}}),geometryType="esriGeometryEnvelope",inSR=4326,spatialRel="esriSpatialRelIntersects")
    # Native ArcGIS JSON is more widely supported by public state and federal services.
    d=get(url+"/query",args)
    if d.get("exceededTransferLimit"): raise ValueError("Truncated feature query")
    if not isinstance(d.get("features"),list): raise ValueError("Feature collection not returned")
    if len(d["features"])>=1000: raise ValueError("Potentially truncated feature query")
    return esri_features(d["features"],d.get("spatialReference"))
def props(f): return {str(k).lower():v for k,v in (f.get("properties") or {}).items()}
def metric_geom(f):
    g=shape(f["geometry"])
    return make_valid(transform(TO_M,g))
def poly(g):
    if g.geom_type in ("Polygon","MultiPolygon"): return g
    if hasattr(g,"geoms"): return unary_union([poly(x) for x in g.geoms])
    return GeometryCollection()
def line(g):
    if g.geom_type in ("LineString","MultiLineString"): return g
    if hasattr(g,"geoms"): return unary_union([line(x) for x in g.geoms])
    return GeometryCollection()
def geo(g,tol=1):
    if g.is_empty: return None
    return mapping(transform(TO_LL,g.simplify(tol,preserve_topology=True)))
def bounds(g): return transform(TO_LL,g).bounds
def point(p):
    g=p.get("geo") or {}
    try:
        x,y=float(g["lng"]),float(g["lat"])
        if not (-107<x<-93 and 25<y<37): return None
        return transform(TO_M,Point(x,y))
    except (KeyError,TypeError,ValueError): return None
def sql(s): return "'"+str(s).replace("'","''")+"'"
def county_name(p):
    return re.split(r"[\(\;]",str(p.get("county","")))[0].strip().lower()
def identify_parcels(pin,acres,multi=False):
    if pin is None: raise ValueError("No listing pin; county parcel map identify needs a location")
    # The public StratMap service intentionally exposes Identify, not Query. Use its supported operation.
    x,y=TO_LL(pin.x,pin.y)
    search_m=max(350,min(1200,math.sqrt(float(acres)*ACRE)*2))
    extent=bounds(pin.buffer(search_m))
    ext=",".join(map(str,extent))
    base={"sr":4326,"layers":"all:0","tolerance":2,"mapExtent":ext,"imageDisplay":"800,800,96","returnGeometry":"true","returnFieldName":"true","returnUnformattedValues":"true","f":"json"}
    result=[]
    # Envelope can return all adjacent parcels (useful for two-tract listings).
    for geometry,typ in ((ext,"esriGeometryEnvelope"),(f"{x},{y}","esriGeometryPoint")):
        try:
            d=get(P.rsplit("/",1)[0]+"/identify",{**base,"geometry":geometry,"geometryType":typ})
            rows=d.get("results")
            if not isinstance(rows,list): raise ValueError("Identify results unavailable")
            result.extend(esri_features(rows))
            if result and not multi: break
        except Exception:
            if typ=="esriGeometryPoint" and not result: raise
    dedup={}
    for f in result:
        pr=props(f)
        if f.get("geometry"): dedup[(str(pr.get("prop_id")),str(pr.get("geo_id")),str(pr.get("county")))]=f
    return list(dedup.values())
def parcel(p,pin):
    # Listing notes may qualify a parcel ID as the parent tract. Preserve the qualification.
    ids=[str(i).split(" (",1)[0].strip() for i in (p.get("parcelIds") or []) if re.fullmatch(r"[A-Za-z0-9._-]{1,50}",str(i).split(" (",1)[0].strip())]
    c=county_name(p)
    if not ids or c not in FIPS: return {"status":"unresolved","note":"No usable county/parcel ID; no parcel-wide metrics."},None
    groups=[]
    for i in ids:
        opts=[i]
        if c=="milam" and re.fullmatch(r"R\d+",i,re.I): opts.append(i[1:])
        if i.isdigit(): opts.append(str(int(i)))
        groups.append(opts)
    fs=[]
    # Bastrop County publishes a direct queryable appraisal layer; statewide map is the fallback.
    if c=="bastrop" and all(i.isdigit() for i in ids):
        try:
            layer="https://maps.co.bastrop.tx.us/server/rest/services/Cadastral_BP/Bastrop_County_Parcels/FeatureServer/0"
            fs=query(layer,"prop_id IN ("+",".join(str(int(i)) for i in ids)+")","prop_id,prop_id_text,owner_tax_yr")
            for f in fs:
                pr=f["properties"];pr["county"]="Bastrop";pr["fips"]=FIPS[c];pr["tax_year"]=props(f).get("owner_tax_yr")
            r,g=match_parcel(p,groups,fs,pin)
            if r.get("status")!="unresolved":
                r["source"]=layer
                return r,g
        except Exception: pass
    if pin is None:
        return {"status":"unresolved","note":"No listing pin for map identification. Request surveyed tract coordinates and CAD IDs."},None
    fs=identify_parcels(pin,p["acres"],len(ids)>1)
    fs=[f for f in fs if str(props(f).get("county","")).strip().lower()==c or str(props(f).get("fips"))==FIPS[c]]
    return match_parcel(p,groups,fs,pin)
def match_parcel(p,groups,fs,pin):
    selected=[]
    for group in groups:
        matches=[f for f in fs if str(props(f).get("prop_id")).strip() in group or str(props(f).get("geo_id")).strip() in group]
        if len(matches)!=1: return {"status":"unresolved","note":"Missing or ambiguous appraisal parcel ID match; no parcel-wide metrics."},None
        if matches[0] not in selected: selected.append(matches[0])
    g=poly(unary_union([metric_geom(f) for f in selected]))
    if g.is_empty or g.area<=0: return {"status":"unresolved","note":"Appraisal geometry unavailable."},None
    a=g.area/ACRE
    result={"status":"matched","gisAcres":round(a,2),"listedAcres":p["acres"],"source":P,"records":[{k:props(f).get(k) for k in ("prop_id","geo_id","legal_area","lgl_area_unit","tax_year","date_acq","land_value","imp_value","mkt_value")} for f in selected]}
    if abs(a-float(p["acres"]))>max(.25,.10*float(p["acres"])):
        result.update(status="acreageMismatch",note="Appraisal geometry differs materially from advertised acreage (possible parent tract or subdivision); no parcel-wide metrics.")
        return result,None
    if pin is not None and g.distance(pin)>.5*MILE:
        result.update(status="locationMismatch",note="Listing pin is more than half a mile from appraisal geometry; resolve location before calculating parcel metrics.")
        return result,None
    if any("parent" in str(i).lower() for i in p.get("parcelIds",[])):
        result.update(status="unresolved",note="Listing explicitly identifies a parent parcel; verify the separately conveyed survey before parcel-wide metrics.")
        return result,None
    result.update(boundary=geo(g),note="Matched county appraisal ID(s) and acreage; appraisal geometry, not survey-grade.")
    return result,g
def flood_calc(g,fs):
    covered=[];hazard=[];way=[];moderate=[];zones=set()
    for f in fs:
        pr=props(f);z=str(pr.get("fld_zone") or "").upper();sub=str(pr.get("zone_subty") or "").upper();sf=str(pr.get("sfha_tf") or "").upper()
        x=poly(g.intersection(metric_geom(f)))
        if x.is_empty or x.area<.01: continue
        zones.add(z+(" — "+sub if sub else ""))
        if z in ("D","OPEN WATER") or "UNDETERMINED" in sub or "NOT INCLUDED" in sub or "AREA NOT" in sub: continue
        if sf not in ("T","F"): continue
        covered.append(x)
        if sf=="T": hazard.append(x)
        if "FLOODWAY" in sub and "NON-" not in sub: way.append(x)
        if "0.2 PCT" in sub: moderate.append(x)
    def u(xs): return unary_union(xs) if xs else GeometryCollection()
    cov=u(covered);h=u(hazard);fw=u(way);m=u(moderate)
    pc=lambda x:round(min(100,100*x.area/g.area),1)
    coverage=pc(cov)
    outside=cov.difference(h)
    return {"status":"complete" if coverage>=99 else "partial" if coverage>0 else "unmapped",
            "coveragePct":coverage,"sfhaPct":pc(h) if coverage>=99 else None,
            "mappedSfhaAcres":round(h.area/ACRE,2),"mappedOutsideSfhaAcres":round(outside.area/ACRE,2),
            "floodwayAcres":round(fw.area/ACRE,2) if coverage>0 else None,
            "moderateAcres":round(m.area/ACRE,2) if coverage>0 else None,
            "zones":sorted(zones),"sfhaGeometry":geo(h),"floodwayGeometry":geo(fw),
            "note":"Only mapped classifications count. Outside SFHA is not flood-free; unmapped area remains unknown."},outside
def flood(g):
    try: fs=query(F,fields="FLD_ZONE,ZONE_SUBTY,SFHA_TF",bounds=bounds(g))
    except Exception: fs=query(F_ALT,fields="FLD_ZONE,ZONE_SUBTY,SFHA_TF",bounds=bounds(g))
    return flood_calc(g,fs)
def grid(g):
    step=max(15,math.sqrt(g.area/180))
    x0,y0,x1,y1=g.bounds
    # Bound the workload even for long, narrow or disjoint shapes.
    step=max(step,math.sqrt((x1-x0)*(y1-y0)/900),max(x1-x0,y1-y0)/120)
    out={}
    for i in range(max(1,math.ceil((x1-x0)/step))):
        for j in range(max(1,math.ceil((y1-y0)/step))):
            q=Point(x0+(i+.5)*step,y0+(j+.5)*step)
            if g.covers(q): out[(i,j)]=q
    return step,out
def sample(url,pts,extra=None):
    # ArcGIS returns coordinates in the geometry's CRS. Match spatially, not by array order.
    if not pts: return {}
    coords=[TO_LL(q.x,q.y) for q in pts.values()]
    args={"geometry":json.dumps({"points":coords,"spatialReference":{"wkid":4326}}),"geometryType":"esriGeometryMultipoint","returnFirstValueOnly":"true","interpolation":"RSP_BilinearInterpolation","f":"json"}
    args.update(extra or {})
    d=get(url+"/getSamples",args,post=True)
    if not isinstance(d.get("samples"),list): raise ValueError("Raster samples unavailable")
    out={}
    for row in d["samples"]:
        try:
            loc=row["location"];x,y=float(loc["x"]),float(loc["y"])
            if not (-180<=x<=180 and -90<=y<=90): continue
            q=Point(*TO_M(x,y));k=min(pts,key=lambda k:pts[k].distance(q))
            if q.distance(pts[k])>3: continue
            v=float(str(row["value"]).split()[0])
            if math.isfinite(v): out[k]=v
        except (KeyError,TypeError,ValueError,IndexError): continue
    return out
def terrain_calc(step,pts,values,outside=None):
    values={k:v for k,v in values.items() if k in pts and -100<=v<=4000}
    n=len(values);coverage=round(100*n/max(1,len(pts)),1)
    slopes={}
    for i,j in values:
        neighbors=[(i-1,j),(i+1,j),(i,j-1),(i,j+1)]
        if all(k in values for k in neighbors):
            dx=(values[neighbors[1]]-values[neighbors[0]])/(2*step)
            dy=(values[neighbors[3]]-values[neighbors[2]])/(2*step)
            slopes[(i,j)]=100*math.hypot(dx,dy)
    slope_cov=round(100*len(slopes)/max(1,len(pts)),1)
    enough=n>=8 and coverage>=75
    enough_slope=len(slopes)>=8 and slope_cov>=50
    gentle=round(100*sum(s<=10 for s in slopes.values())/len(slopes),1) if enough_slope else None
    flat_dry=sum(s<=10 and outside.covers(pts[k]) for k,s in slopes.items()) if outside is not None else None
    return {"status":"sampled" if enough else "insufficient","sampleCount":n,"sampleCoveragePct":coverage,"gridMeters":round(step,1),
            "minFt":round(min(values.values())*3.28084) if enough else None,
            "maxFt":round(max(values.values())*3.28084) if enough else None,
            "reliefFt":round((max(values.values())-min(values.values()))*3.28084) if enough else None,
            "slopeSamples":len(slopes),"slopeCoveragePct":slope_cov,"gentleSamplePct":gentle,
            "gentleOutsideSfhaSamplePct":round(100*flat_dry/len(slopes),1) if enough_slope and flat_dry is not None else None,
            "note":"USGS elevation grid; slope is a central-difference screening estimate, gentle <=10% grade. Samples are not surveyed buildable acres."}
def canopy(pts):
    # Require an explicit service vintage: no uncontrolled time mosaic.
    meta=get(T,{"f":"json"})
    end=meta.get("timeInfo",{}).get("timeExtent",[None,None])[-1]
    if not isinstance(end,(int,float)): raise ValueError("Canopy service does not expose a reliable time extent")
    year=datetime.fromtimestamp(end/1000,timezone.utc).year
    v=sample(T,pts,{"time":str(end),"interpolation":"RSP_NearestNeighbor"})
    v=[x for x in v.values() if 0<=x<=100]
    cov=round(100*len(v)/max(1,len(pts)),1)
    return {"status":"sampled" if len(v)>=8 and cov>=75 else "insufficient","year":year,"sampleCount":len(v),"coveragePct":cov,"meanPct":round(statistics.mean(v),1) if len(v)>=8 and cov>=75 else None,"note":"30 m modeled canopy; not individual trees or a survey."}
def wells(g,pin):
    base=g if g is not None else pin
    if base is None: return {"status":"unavailable","note":"No reliable candidate location."}
    # One-mile radius from verified appraisal parcel edge or approximate listing pin.
    radius=base.buffer(MILE)
    fs=None
    fields="WellReportTrackingNumber,WellType,ProposedUse,BoreholeDepthFt,InjuriousWaterQuality,PluggingReportTrackingNumber"
    for url in (W,W.replace("/FeatureServer/","/MapServer/"),"https://services2.twdb.texas.gov/server/rest/services/Public/WellReports/FeatureServer/0"):
        try:
            fs=query(url,fields=fields,bounds=bounds(radius));break
        except Exception as exc: error=exc
    if fs is None: raise error
    rows=[]
    for f in fs:
        pr=props(f)
        if not f.get("geometry"): continue
        q=metric_geom(f)
        if q.distance(base)>MILE or pr.get("pluggingreporttrackingnumber"): continue
        use=str(pr.get("proposeduse") or "").lower();typ=str(pr.get("welltype") or "").lower()
        if not any(x in use for x in ("domestic","livestock","public supply","irrigation")) or any(x in typ for x in ("monitor","test","injection")): continue
        dep=pr.get("boreholedepthft")
        rows.append((q.distance(base),dep,pr.get("wellreporttrackingnumber"),pr.get("injuriouswaterquality")))
    unique={}
    for i,row in enumerate(rows): unique.setdefault(row[2] or "unknown-"+str(i),row)
    rows=sorted(unique.values(),key=lambda r:r[0]);depths=[x[1] for x in rows if isinstance(x[1],(int,float)) and 0<x[1]<10000]
    return {"status":"queried","basis":"parcel edge" if g is not None else "approximate listing pin","radiusMiles":1,"reportCount":len(rows),"depthCount":len(depths),"medianDepthFt":round(statistics.median(depths)) if depths else None,"minDepthFt":min(depths) if depths else None,"maxDepthFt":max(depths) if depths else None,"nearestMiles":round(rows[0][0]/MILE,2) if rows else None,"reportIds":[x[2] for x in rows[:8] if x[2]],"note":"Submitted records since 2001, selected uses only; not a guarantee of active wells, yield, water quality or drilling permission."}
def hydro(g):
    area=g.buffer(100)
    flows=query(H+"/50",where="featuretype IN (1,2,3)",fields="gnisidlabel,featuretypelabel,featuretype",bounds=bounds(area))
    bodies=query(H+"/60",fields="gnisidlabel,featuretypelabel,featuretype",bounds=bounds(area))
    lines=[];water=[];near=[];names=set()
    for fs,bucket,fn in ((flows,lines,line),(bodies,water,poly)):
        for f in fs:
            x=fn(metric_geom(f))
            if x.is_empty or not area.intersects(x): continue
            near.append(x)
            if x.intersects(g):
                bucket.append(fn(g.intersection(x)))
                label=props(f).get("gnisidlabel")
                if label: names.add(str(label))
    l=unary_union(lines);w=unary_union(water)
    return {"status":"queried","mappedFlowlineFt":round(l.length*3.28084),"mappedWaterbodyAcres":round(w.area/ACRE,2),"nearestMappedWaterFt":round(min(x.distance(g) for x in near)*3.28084) if near else None,"names":sorted(names),"flowGeometry":geo(l),"waterGeometry":geo(w),"note":"Mapped surface features within 100 m; flowline is not frontage length and does not establish perennial flow, access or water rights."}
def route(pin):
    if pin is None: return {"status":"unavailable","note":"Listing pin unavailable."}
    x,y=TO_LL(pin.x,pin.y)
    d=get(ROUTE+"/route/v1/driving/"+f"{ORIGIN[0]},{ORIGIN[1]};{x},{y}",{"overview":"false","steps":"false","alternatives":"false"})
    if d.get("code")!="Ok" or not d.get("routes"): raise ValueError("No road route")
    r=d["routes"][0]
    return {"status":"estimated","miles":round(float(r["distance"])/MILE,1),"minutes":round(float(r["duration"])/60),"note":"OSRM estimate from public Cedar Park city reference to listing pin; not live traffic or private home."}
def failure(exc):
    return {"status":"unavailable","note":type(exc).__name__+": "+str(exc)[:220]}
def guarded(fn,*args):
    try: return fn(*args)
    except Exception as exc: return failure(exc)
def analyze(p):
    pin=point(p);rec={"inputKey":signature(p),"checkedAt":now(),"listingAcres":p["acres"],"listingPin":p.get("geo"),"status":"attempted"}
    try: rec["parcel"],g=parcel(p,pin)
    except Exception as exc: rec["parcel"],g=failure(exc),None
    rec["route"]=guarded(route,pin)
    rec["wells"]=guarded(wells,g,pin)
    if g is None:
        # Point context is useful, but cannot substitute for a parcel polygon.
        for k in ("flood","terrain","canopy","hydro"): rec[k]={"status":"unavailable","note":"Requires matched candidate parcel boundary; not calculated from a listing pin or parent tract."}
        return rec
    outside=None
    try:
        rec["flood"],outside=flood(g)
        if rec["flood"]["status"]!="complete": outside=None
    except Exception as exc: rec["flood"]=failure(exc)
    step,pts=grid(g)
    rec["terrain"]=guarded(lambda:terrain_calc(step,pts,sample(E,pts),outside))
    rec["canopy"]=guarded(canopy,pts)
    rec["hydro"]=guarded(hydro,g)
    return rec
def main():
    candidates=json.loads((ROOT/"candidates.json").read_text())
    out=ROOT/"geospatial.json"
    try: prev=json.loads(out.read_text()).get("properties",{})
    except (OSError,ValueError): prev={}
    results={}
    for p in candidates["candidates"]:
        # Cache only completed inputs for 7 days; failed/mismatched queries are retried next deployment.
        old=prev.get(p["id"],{})
        try: age=(datetime.now(timezone.utc)-datetime.fromisoformat(old["checkedAt"])).total_seconds()
        except (KeyError,TypeError,ValueError): age=1e20
        usable=old.get("parcel",{}).get("status")=="matched" and all(old.get(k,{}).get("status") in good for k,good in (("flood",("complete","partial","unmapped")),("terrain",("sampled","insufficient")),("canopy",("sampled","insufficient")),("hydro",("queried",)),("wells",("queried",)),("route",("estimated",))))
        if old.get("inputKey")==signature(p) and usable and age<6*86400 and "--refresh" not in sys.argv:
            results[p["id"]]=old;continue
        print("GIS screening",p["id"],p["title"],flush=True)
        results[p["id"]]=analyze(p)
        # checkpoint after each attempt so job termination can never publish a false full success
        print("  "+", ".join(k+":"+str(results[p["id"]].get(k,{}).get("status")) for k in ("parcel","flood","terrain","canopy","hydro","wells","route")),flush=True)
    report={"schemaVersion":1,"candidateRunId":candidates["runId"],"generatedAt":now(),"sources":{"parcel":P,"flood":F,"terrain":E,"canopy":T,"hydro":H,"wells":W,"route":ROUTE},"properties":results}
    tmp=out.with_suffix(".tmp")
    tmp.write_text(json.dumps(report,indent=2,allow_nan=False)+"\n");tmp.replace(out)
if __name__=="__main__": main()
