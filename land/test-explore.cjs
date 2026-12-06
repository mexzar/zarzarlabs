"use strict";
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm");
const data=JSON.parse(fs.readFileSync("land/candidates.json","utf8"));
const context=vm.createContext({console});
vm.runInContext(fs.readFileSync("land/explore.js","utf8")+"\nthis.moduleUnderTest=LandExplore;",context);
const e=context.moduleUnderTest;
assert.equal(data.candidates.length>=7,true);
for(const p of data.candidates){if(p.geo){assert.ok(e.validPoint(p.geo),p.id);assert.ok(p.geo.source&&p.geo.url,p.id)}else{assert.ok(p.geoUnavailableReason,p.id);assert.equal(e.routeText(p),"Listing pin unavailable")}assert.ok(p.listing.description&&p.listing.sections.length&&p.listing.sourceLinks.length,p.id);assert.ok(e.routeURL(p).includes("travelmode=driving"));assert.ok(e.detail(p).includes("listing-description"));assert.ok(e.detail(p).includes('id="route-map"'));assert.ok(e.detail(p).includes('id="aerial-map"'));assert.ok(e.badge(p).includes(p.id))}
assert.equal(e.formatMetric({distance:80467.2,duration:4500}),"50.0 mi · 1 h 15 min");
assert.equal(e.formatMetric({distance:null,duration:null}),"Road route unavailable");
assert.equal(e.validPoint({lat:91,lng:0}),false);
assert.equal(e.timeLabel(1800),"30 min");
const page=fs.readFileSync("land/index.html","utf8");
for(const id of ["origin-label","set-home","origin-dialog","home-lat","home-lng","save-home","refresh-routes","home-address"])assert.ok(page.includes('id="'+id+'"'),id);
console.log("Land listing and map data smoke tests passed.");
