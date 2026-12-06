import unittest
from unittest.mock import patch
from shapely.geometry import box, mapping, Point, Polygon
import geospatial as g

def feat(x, **attrs):
    return {"type":"Feature","geometry":mapping(g.transform(g.TO_LL,x)),"properties":attrs}

class TestGeo(unittest.TestCase):
    def setUp(self):
        self.base=box(1000000,1000000,1000000+200,1000000+200)
        self.p={"acres":self.base.area/g.ACRE,"county":"Burnet","parcelIds":["1"]}
    def test_match_parent_and_pin(self):
        r,b=g.match_parcel(self.p,[["1"]],[feat(self.base,prop_id="1")],self.base.centroid)
        self.assertEqual(r["status"],"matched")
        self.assertIsNotNone(b)
        r,b=g.match_parcel(self.p,[["1"]],[feat(self.base.buffer(100),prop_id="1")],None)
        self.assertEqual(r["status"],"acreageMismatch")
        self.assertIsNone(b)
        r,b=g.match_parcel(self.p,[["1"]],[feat(self.base,prop_id="1")],Point(0,0))
        self.assertEqual(r["status"],"locationMismatch")
        self.assertIsNone(b)
    def test_native_esri_polygon_hole(self):
        rings=[[[0,0],[0,2],[2,2],[2,0],[0,0]],[[.5,.5],[1.5,.5],[1.5,1.5],[.5,1.5],[.5,.5]]]
        geom=g.shape(g.esri_geometry({"rings":rings,"spatialReference":{"wkid":4326}}))
        self.assertAlmostEqual(geom.area,3)
    def test_flood_partial_and_union(self):
        a=box(1000000,1000000,1000100,1000200)
        b=box(1000100,1000000,1000200,1000200)
        fs=[feat(a,FLD_ZONE="AE",SFHA_TF="T"),feat(a,FLD_ZONE="AE",SFHA_TF="T")]
        r,_=g.flood_calc(self.base,fs)
        self.assertEqual(r["coveragePct"],50)
        self.assertIsNone(r["sfhaPct"])
        r,_=g.flood_calc(self.base,fs+[feat(b,FLD_ZONE="X",SFHA_TF="F")])
        self.assertEqual(r["sfhaPct"],50)
        self.assertEqual(r["coveragePct"],100)
        r,_=g.flood_calc(self.base,[])
        self.assertEqual(r["status"],"unmapped")
        self.assertIsNone(r["sfhaPct"])
    def test_terrain(self):
        step,pts=g.grid(self.base)
        v={k:100+q.x*.05-50000 for k,q in pts.items()}
        r=g.terrain_calc(step,pts,v,self.base)
        self.assertEqual(r["gentleSamplePct"],100)
        self.assertEqual(r["gentleOutsideSfhaSamplePct"],100)
        self.assertIsNone(g.terrain_calc(step,pts,{})["gentleSamplePct"])
    def test_no_geometry_never_reports_parcel_metrics(self):
        p={"id":"a","acres":10,"county":"Burnet","parcelIds":[]}
        with patch.object(g,"route",return_value={"status":"unavailable"}),patch.object(g,"wells",return_value={"status":"unavailable"}):
            r=g.analyze(p)
        self.assertEqual(r["parcel"]["status"],"unresolved")
        self.assertEqual(r["flood"]["status"],"unavailable")
        self.assertEqual(r["terrain"]["status"],"unavailable")
if __name__=="__main__":unittest.main()
