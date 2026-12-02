export const drawSurfaces = (() => {
  const width = 1920, height = 1080;
  let cached;

  // Path vertices lie on the exposed left, entrance, center and right roof
  // ledges of the photograph. The low roofs have separately traced planes.
  const ridges = [
    [[0,238],[322,303],[425,224],[658,282]],
    [[441,226],[479,221],[560,239]],
    [[645,362],[706,373],[727,367],[910,408]],
    [[912,413],[953,423]],
    [[970,451],[1054,430],[1055,421],[1238,377],[1254,382],[1303,371]],
    [[1304,333],[1552,223],[1663,278]],
    [[1664,307],[1705,297],[1790,339]],
    [[1608,319],[1656,329],[1802,391]],
    [[1798,620],[1812,615],[1832,613],[1854,617],[1871,623],[1920,622]],
    [[154,641],[352,501],[635,537]],
    [[589,520],[758,414],[1019,466]],
    [[989,547],[1052,561]],
    [[1008,649],[1274,676]],
    [[1683,658],[1830,708],[1879,713]],
    [[186,699],[271,657],[411,678],[711,695]],
    [[90,708],[156,698],[185,701]],
  ];
  const roofPlanes = [
    [[154,640],[351,499],[635,533],[635,541],[350,511],[165,651]],
    [[590,513],[758,411],[1019,462],[1018,473],[758,426],[601,521]],
    [[185,697],[268,655],[324,651],[380,657],[488,666],[704,684],[712,690],[602,688],[431,682],[376,679],[319,672],[271,664],[195,705]],
    [[990,542],[1052,554],[1053,561],[990,551]],
    [[1008,647],[1094,648],[1227,661],[1274,671],[1273,678],[1120,664],[1016,655]],
    [[1681,658],[1681,651],[1808,681],[1834,698],[1880,708],[1879,712],[1830,708]],
    [[92,707],[152,696],[194,694],[238,700],[236,706],[150,702]],
  ];
  const walkway = [
    [[0,884],[61,879],[150,878],[214,878],[324,873],[403,864],[529,856],[646,855],[729,853],[868,850],[1008,865],[1077,858],[1180,849],[1229,842],[1326,831],[1467,836],[1555,836],[1672,824],[1710,826],[1770,819],[1920,827],[1920,846],[1779,841],[1680,848],[1570,859],[1445,869],[1366,862],[1300,861],[1229,875],[1082,886],[1012,883],[888,875],[777,881],[731,894],[486,901],[311,904],[130,915],[0,915]],
    [[178,841],[230,836],[280,836],[317,855],[262,871],[181,878],[157,869]],
    [[727,833],[789,826],[877,835],[1024,852],[1046,864],[893,856],[777,861],[723,851]],
  ];
  const curb = [
    [[0,899],[124,894],[234,890],[363,885],[492,877],[660,867],[748,866],[872,870],[978,871],[1063,864],[1143,858],[1256,846],[1364,845],[1489,848],[1576,840],[1716,834],[1813,831],[1920,838]],
    [[1920,978],[1876,986],[1835,1009],[1815,1035],[1844,1054],[1900,1072],[1920,1077]],
  ];
  const garden = [
    [[0,882],[44,878],[76,881],[110,874],[139,870],[162,868],[170,876],[123,886],[70,892],[0,895]],
    [[290,871],[323,861],[349,863],[380,851],[414,853],[457,859],[485,851],[529,849],[571,857],[599,854],[619,857],[644,861],[676,862],[714,859],[742,862],[784,857],[819,861],[855,862],[881,871],[701,875],[508,885],[458,882],[360,888],[280,888]],
    [[1001,861],[1035,859],[1071,851],[1107,852],[1141,848],[1182,850],[1211,844],[1243,845],[1277,839],[1293,850],[1323,847],[1358,843],[1390,847],[1424,841],[1462,840],[1485,847],[1526,845],[1559,844],[1565,851],[1499,857],[1396,856],[1354,849],[1294,851],[1097,865],[1003,873]],
    [[1920,978],[1888,983],[1854,993],[1830,1018],[1822,1028],[1844,1041],[1883,1055],[1920,1062]],
  ];
  const metal = [
    [[690,798],[1043,818]], [[704,810],[1043,832]], [[1288,796],[1534,813]], [[1288,807],[1535,822]],
    [[274,858],[363,860]], [[1512,837],[1593,834]],
  ];
  const wallCap = [[0,772],[82,769.5],[151.4,768.5],[151.4,773.1],[82,774],[0,776.2]];
  const vehicleTops = [
    [[1851,794],[1858,792],[1871,790.8],[1879,792],[1882,795],[1873,794.1],[1857,795.7]],
    [[1892.5,793],[1904,789.7],[1920,789.4],[1920,792.9],[1904,793.2],[1893,795.4]],
    [[1880,807.3],[1890,804.8],[1920,805.7],[1920,809.2],[1890,808.4],[1882,810.2]],
  ];
  const vehicleSilhouettes = [
    [[1848,797],[1851,794],[1859,790],[1872,790],[1880,792],[1886,797],[1894,809],[1895,825],[1888,830],[1848,831]],
    [[1879,807],[1885,802],[1892,793],[1901,790],[1920,788],[1920,830],[1880,830],[1876,823]],
  ];
  const shrubTops = [
    [12,862,16,6],[123,857,26,7],[331,831,32,7],[407,845,15,5],[452,847,17,7],
    [508,831,45,9],[551,838,25,6],[592,848,22,5],[631,852,17,6],[691,854,23,5],
    [735,852,22,6],[814,854,20,5],[1068,851,25,6],[1120,843,26,8],[1183,832,24,6],
    [1252,832,32,8],[1283,840,19,6],[1366,835,32,8],[1433,837,21,6],[1474,834,25,7],
    [1574,829,29,5],[1623,834,52,5],
  ];
  const sills = [
    [[38.5, 391.6], [115.5, 403.5]],
    [[40.0, 524.5], [115.5, 531.5]],
    [[40.0, 656.5], [115.5, 661.6]],
    [[179.4, 413.2], [249.2, 423.7]],
    [[179.4, 538.6], [250.6, 544.9]],
    [[333.1, 436.0], [380.0, 442.3]],
    [[992.8, 538.8], [1009.4, 535.2]],
    [[1034.4, 530.7], [1056.9, 527.0]],
    [[1035.9, 618.5], [1055.4, 614.7]],
    [[1089.1, 518.8], [1124.4, 511.6]],
    [[1089.1, 609.8], [1124.4, 602.5]],
    [[1159.5, 502.9], [1197.7, 496.3]],
    [[1159.5, 603.6], [1197.7, 596.4]],
    [[1270.1, 489.5], [1301.2, 484.2]],
    [[1270.1, 591.3], [1301.2, 586.1]],
    [[1271.6, 689.6], [1304.0, 687.0]],
    [[1281.6, 805.5], [1304.0, 809.2]],
    [[1326.2, 472.2], [1367.3, 466.4]],
    [[1326.2, 576.3], [1368.7, 572.0]],
    [[1327.6, 685.2], [1367.3, 681.0]],
    [[1330.5, 807.2], [1368.7, 809.1]],
    [[1474.2, 446.5], [1519.6, 439.7]],
    [[1474.2, 560.8], [1519.6, 554.9]],
    [[1475.6, 675.1], [1519.6, 670.4]],
    [[1475.6, 807.1], [1518.2, 810.0]],
    [[1714.2, 437.3], [1733.7, 443.8]],
    [[1714.2, 517.5], [1733.7, 523.2]],
    [[1715.6, 618.4], [1735.2, 622.8]],
    [[412,506.5],[499,518]],
    [[427,642],[504,646.5]],
    [[551,651],[595,654]],
    [[366,795.3],[408,796.2]],
    [[422,796.5],[457,797]],
    [[511,796.8],[521,797.2]],
    [[536,797.2],[569,797.6]],
    [[595,798],[627,798.8]],
    [[641,798.8],[661,799.1]],
    [[1075,797],[1127,799]],
    [[1140,799],[1175,800.3]],
    [[1193,800.5],[1235,801.7]],
    [[902,728.1],[959,728.6]],
  ];
  const parking = [[0,907],[224,898],[368,892],[518,885],[669,875],[780,883],[918,878],[1047,878],
    [1163,866],[1303,855],[1450,859],[1590,849],[1698,837],[1833,836],[1920,842],[1920,978],
    [1871,994],[1838,1007],[1824,1029],[1851,1050],[1920,1078],[1920,1080],[0,1080]];
  const driftBanks = [
    [[0,881],[78,880],[174,889],[258,876],[365,879],[461,870],[573,870],[661,867],[724,867],[777,879],[720,906],[607,900],[526,904],[457,889],[335,909],[200,911],[71,919],[0,928]],
    [[808,866],[898,868],[962,865],[1060,859],[1186,855],[1309,845],[1391,856],[1443,848],[1501,850],[1570,842],[1660,839],[1715,832],[1820,833],[1877,826],[1920,831],[1920,854],[1876,854],[1817,865],[1720,870],[1591,880],[1470,879],[1390,892],[1267,880],[1165,897],[1065,897],[991,904],[879,901],[824,892]],
    [[0,1008],[92,1001],[173,1010],[286,1020],[353,1038],[382,1062],[506,1080],[0,1080]],
    [[1920,975],[1866,999],[1835,1017],[1819,1038],[1868,1057],[1920,1080],[1747,1080],[1741,1064],[1765,1045],[1812,1029],[1804,1008],[1836,997]],
  ];

  const clamp = (n, low=0, high=1) => Math.min(high, Math.max(low,n));
  const ease = (lo,hi,v) => {
    const t=clamp((v-lo)/(hi-lo));
    return t*t*(3-2*t);
  };
  function canvas() {
    const el = document.createElement('canvas');
    el.width = width;
    el.height = height;
    return el;
  }
  function polygons(context, shapes, shade='white') {
    context.fillStyle=shade;
    for (const points of shapes) {
      context.beginPath();
      context.moveTo(...points[0]);
      for (const point of points.slice(1)) context.lineTo(...point);
      context.closePath();
      context.fill();
    }
  }
  function ribbons(context, lines, depth, lift=0, shade='white', salt=0) {
    context.fillStyle=shade;
    for (let j=0;j<lines.length;j++) {
      const points=lines[j];
      const expanded=[];
      for(let k=1;k<points.length;k++) {
        const [ax,ay]=points[k-1], [bx,by]=points[k];
        const parts=Math.max(1,Math.ceil(Math.hypot(bx-ax,by-ay)/4.4));
        for(let i=0;i<parts;i++) {
          const t=i/parts;
          const x=ax+(bx-ax)*t, y=ay+(by-ay)*t;
          const wave=.54*Math.sin(x*.23+y*.15+salt)+.3*Math.sin(x*.61-y*.33+j);
          expanded.push([x,y-lift+depth*.1*wave,y+depth*(.78+.25*wave)]);
        }
      }
      const last=points[points.length-1];
      expanded.push([last[0],last[1]-lift,last[1]+depth*.67]);
      context.beginPath();
      context.moveTo(expanded[0][0], expanded[0][1]);
      for (const [x,top] of expanded) context.lineTo(x,top);
      for (let i=expanded.length-1;i>=0;i--) context.lineTo(expanded[i][0],expanded[i][2]);
      context.closePath();
      context.fill();
    }
  }
  function sampleNoise() {
    const buffer=new Float32Array(width*height);
    const peaks=[[88,30,.38],[31,13,.30],[12,5,.20],[4,3,.12]];
    let seed=21837;
    const random=()=> {
      seed=(Math.imul(1664525,seed)+1013904223)|0;
      return (seed>>>0)/4294967296;
    };
    for (const [xGap,yGap,weight] of peaks) {
      const cols=Math.ceil(width/xGap)+1, rows=Math.ceil(height/yGap)+1;
      const grid=Float32Array.from({length:cols*rows},random);
      const fractions=new Float32Array(width), columns=new Uint16Array(width);
      for(let x=0;x<width;x++) {
        const position=x/xGap, col=Math.floor(position), a=position-col;
        columns[x]=col;
        fractions[x]=a*a*(3-2*a);
      }
      for(let y=0;y<height;y++) {
        const position=y/yGap, row=Math.floor(position), a=position-row;
        const blend=a*a*(3-2*a), offset=row*cols;
        for(let x=0;x<width;x++) {
          const k=offset+columns[x], w=fractions[x];
          const upper=grid[k]+(grid[k+1]-grid[k])*w;
          const lower=grid[k+cols]+(grid[k+cols+1]-grid[k+cols])*w;
          buffer[y*width+x]+=(upper+(lower-upper)*blend)*weight;
        }
      }
    }
    return buffer;
  }
  function preserveForeground(context) {
    // The three lantern posts and flagpole are in front of the roof planes.
    // Cut their paths out of the deposit so the photographed edges remain.
    context.globalCompositeOperation='destination-out';
    polygons(context,[
      [[349.8,638],[355.8,638],[355.4,714],[350.0,714]],
      [[523.2,660],[534.3,659],[533.2,674],[533.4,718],[528,718],[527.2,675]],
      [[675.5,652],[690.7,652],[689.8,665],[686.3,673],[686.0,714],[681.8,714],[682,674],[677.7,665]],
      [[1128.7,383],[1135.0,383],[1136.2,418],[1128.7,418]],
      [[1128.7,642],[1138.2,642],[1137.9,680],[1128.8,679]],
    ]);
    context.globalCompositeOperation='source-over';
  }
  // Small, separated patches follow the crossfall of the entrance path
  // and the perspective of the parking pavement.
  const icePatches = [
    {onset:.03,warm:true,points:[[847,854],[866,852],[883,856],[890,860],[875,860],[850,859]]},
    {onset:.18,warm:true,points:[[900,857],[924,859],[941,863],[933,866],[910,863]]},
    {onset:.36,warm:false,points:[[953,865],[980,867],[1015,869],[1032,872],[1003,873],[977,871],[959,872]]},
    {onset:.08,warm:true,points:[[677,921],[707,915],[743,913],[775,915],[800,917],[781,922],[742,924],[717,922],[695,925]]},
    {onset:.23,warm:false,points:[[909,964],[932,957],[972,955],[1019,961],[1029,965],[1005,970],[978,968],[954,970],[928,968]]},
    {onset:.42,warm:false,points:[[1597,929],[1624,922],[1668,922],[1698,925],[1688,929],[1660,932],[1624,930],[1612,932]]},
  ];
  const roofIcicles = [
    [365,520,10,1.8,.12],[371,521,6,1.2,.37],[431,529,8,1.5,.21],[437,530,12,1.9,.33],
    [444,531,5,1,.54],[517,540,7,1.5,.49],[602,551,10,1.6,.30],[608,552,5,1,.62],
    [778,434,10,1.7,.16],[784,435,6,1.2,.43],[844,447,8,1.4,.20],[851,448,13,1.9,.32],
    [916,461,9,1.7,.43],[923,462,5,1.0,.59],[974,473,12,1.9,.25],[982,475,7,1.3,.46],
  ];

  function paintIcePatches(context, ice, overSnow) {
    for (const {onset,warm,points} of icePatches) {
      const amount = ease(onset,Math.min(.95,onset+.56),ice)*overSnow;
      if (amount <= .002) continue;
      const ys = points.map(point => point[1]);
      const top = Math.min(...ys), bottom = Math.max(...ys);
      const color = warm ? '211,197,173' : '163,190,214';
      const sheen = context.createLinearGradient(0,top,0,bottom);
      sheen.addColorStop(0,`rgba(${color},0)`);
      sheen.addColorStop(.31,`rgba(${color},.08)`);
      sheen.addColorStop(.57,`rgba(${color},.19)`);
      sheen.addColorStop(.77,`rgba(${color},.09)`);
      sheen.addColorStop(1,`rgba(${color},0)`);
      context.globalAlpha = amount;
      polygons(context,[points],sheen);
    }
  }

  function paintIcicles(context, ice) {
    for (const [x,y,depth,width,onset] of roofIcicles) {
      const growth = ease(onset,.98,ice);
      if (growth <= .002) continue;
      const length = depth*growth;
      const half = width*(.37+.63*growth)/2;
      const tip = x+.23;
      context.globalAlpha = ease(onset,onset+.16,ice);
      context.beginPath();
      context.moveTo(x-half,y);
      context.quadraticCurveTo(x-half*.54,y+length*.48,tip,y+length);
      context.quadraticCurveTo(x+half*.55,y+length*.42,x+half,y+.32);
      context.closePath();
      context.fillStyle = 'rgba(163,191,210,.47)';
      context.fill();
      context.beginPath();
      context.moveTo(x-half*.32,y+.8);
      context.lineTo(tip-.1,y+length*.73);
      context.strokeStyle = 'rgba(231,241,248,.41)';
      context.lineWidth = .65;
      context.stroke();
    }
  }

  function snowRaised(context) {
    context.filter='blur(2.8px)';
    polygons(context,garden,'rgba(255,255,255,.80)');
    context.filter='none';
    polygons(context,roofPlanes,'rgba(255,255,255,.96)');
    polygons(context,[wallCap],'rgba(255,255,255,.94)');
    polygons(context,vehicleTops,'rgba(255,255,255,.80)');
    ribbons(context,ridges,4.8,1.1,'rgba(255,255,255,.94)',1);
    ribbons(context,sills,2.7,.25,'rgba(255,255,255,.89)',2);
    ribbons(context,metal,2.3,.3,'rgba(255,255,255,.77)',3);
    ribbons(context,curb,5.4,.6,'rgba(255,255,255,.87)',8);
    for(let i=0;i<shrubTops.length;i++) {
      const [x,y,wide,tall]=shrubTops[i];
      for (let flake=0;flake<28;flake++) {
        const azimuth=(flake*.6180339887)%1;
        const s=(azimuth-.5)*wide;
        const apex=tall*Math.sqrt(Math.max(0,1-(s/(wide*.53))**2));
        const py=y-apex*(.25+.59*((flake*.7554)%1));
        const r=(1.8+.17*tall)*(.48+.51*((flake*.4373)%1));
        const drift=context.createRadialGradient(x+s,py,0,x+s,py,r);
        drift.addColorStop(0,'rgba(255,255,255,.59)');
        drift.addColorStop(.53,'rgba(255,255,255,.47)');
        drift.addColorStop(1,'rgba(255,255,255,0)');
        context.fillStyle=drift;
        context.fillRect(x+s-r,py-r,2*r,2*r);
      }
    }
    preserveForeground(context);
  }
  function keepVehiclesClear(context) {
    context.save();
    context.globalCompositeOperation='destination-out';
    polygons(context,vehicleSilhouettes);
    context.restore();
  }
  function frostLayers() {
    const raised=canvas(), verge=canvas(), road=canvas();
    snowRaised(raised.getContext('2d'));
    const vergeCtx=verge.getContext('2d');
    vergeCtx.filter='blur(5px)';
    polygons(vergeCtx,driftBanks);
    polygons(vergeCtx,walkway,'rgba(255,255,255,.69)');
    vergeCtx.filter='none';
    keepVehiclesClear(vergeCtx);
    const roadCtx=road.getContext('2d');
    polygons(roadCtx,[parking]);
    keepVehiclesClear(roadCtx);
    // Less powder remains in the two used vehicle tracks leading toward the
    // camera and through the row directly in front of the entrance.
    roadCtx.globalCompositeOperation='destination-out';
    for(const [x,y,rx,ry,tilt,opacity] of [[1085,968,843,23,-.016,.53],[1118,1025,750,31,.024,.29],
      [1559,896,416,16,-.031,.42],[566,946,362,15,-.014,.37]]) {
      const fade=roadCtx.createRadialGradient(0,0,0,0,0,1);
      fade.addColorStop(0,`rgba(255,255,255,${opacity})`);
      fade.addColorStop(1,'rgba(255,255,255,0)');
      roadCtx.save();
      roadCtx.translate(x,y);
      roadCtx.rotate(tilt);
      roadCtx.scale(rx,ry);
      roadCtx.fillStyle=fade;
      roadCtx.fillRect(-1,-1,2,2);
      roadCtx.restore();
    }
    roadCtx.globalCompositeOperation='source-over';
    const noise=sampleNoise();
    const shadeLayer=(el,kind)=> {
      const ctx=el.getContext('2d'), data=ctx.getImageData(0,0,width,height), p=data.data;
      const roadLayer=kind==='road', edges=kind==='verge', raisedLayer=kind==='raised';
      const relief=raisedLayer?27:31, surrounding=raisedLayer?-.16:.28;
      for(let y=0;y<height;y++) for(let x=0;x<width;x++) {
        const idx=y*width+x, off=idx*4, coverage=p[off+3]/255;
        if(!coverage) continue;
        const n=noise[idx];
        const near=ease(856,1070,y);
        const yellow=ease(990,1820,x)*ease(802,927,y) +
          .34*Math.exp(-(((x-815)/230)**2))*Math.exp(-(((y-862)/46)**2));
        const fine=Math.sin(x*1.51+y*2.16)*Math.cos(x*.81-y*1.87);
          const sparkle=4*fine+10*ease(.49,.73,n);
          const exposure=ease(.25,.64,n);
          const weight=roadLayer ? .35+.64*ease(.32,.64,n) : edges ? .26+.73*ease(.31,.60,n) : .36+.62*ease(.25,.58,n);
          const amount=(roadLayer?.93:edges?.93:.97) * weight * coverage;
          const distanceFog=near*20;
          p[off]=clamp(170+relief*exposure+sparkle+yellow*38+distanceFog+surrounding*18,0,255);
          p[off+1]=clamp(187+relief*exposure+sparkle+yellow*24+distanceFog+surrounding*16,0,255);
          p[off+2]=clamp(211+relief*exposure+sparkle+yellow*5+distanceFog,0,255);
          p[off+3]=255*amount;
      }
      ctx.putImageData(data,0,0);
    };
    shadeLayer(raised,'raised');
    shadeLayer(verge,'verge');
    shadeLayer(road,'road');
    return {raised,verge,road};
  }
  function drawSurfaces(ctx,snow,ice) {
    snow=clamp(snow);
    ice=clamp(ice);
    if(snow<.002 && ice<.002) return;
    ctx.save();
    const paint=(layer,value)=> {
      if(value>.002) {
        ctx.globalAlpha=value;
        ctx.drawImage(layer,0,0);
      }
    };
    if (ice > .002) paintIcePatches(ctx,ice,1-.62*ease(.22,.88,snow));
    if (snow > .006) {
      cached ??= frostLayers();
      paint(cached.road,.91*ease(.14,.97,snow));
      paint(cached.verge,ease(.032,.86,snow));
      paint(cached.raised,ease(.006,.73,snow));
    }
    if (ice > .002) paintIcicles(ctx,ice);
    ctx.restore();
  }
  return drawSurfaces;
})();
