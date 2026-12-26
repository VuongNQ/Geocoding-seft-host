import test from 'node:test';
import assert from 'node:assert/strict';
import {
  NODE_BASE,
  WAY_BASE,
  parseRoads,
  planChanges,
  toOsmChange,
} from '../../scripts/import-roads.mjs';

const HEADER = 'ma,ten,ten_khac,osm_way_id,toa_do,nguon,xoa,ghi_chu\n';
const NEW_ROAD = '4,Hẻm Mới,,,"10.78,106.67; 10.781,106.671",khảo sát,,\n';
const parse = async (rows) => {
  const { roads, errors } = await parseRoads(HEADER + rows);
  assert.deepEqual(errors, []);
  return roads;
};
const errorsOf = async (rows) => (await parseRoads(HEADER + rows)).errors.join('\n');
const osmWay = (tags = {}) => ({ id: 50, nodes: [7, 8], tags: { highway: 'service', ...tags } });

test('road CSV accepts Excel semicolons and a BOM', async () => {
  const { roads, errors } = await parseRoads(
    '\uFEFFma;ten;ten_khac;osm_way_id;toa_do;nguon;xoa\r\n2;Hẻm 5;"Hẻm A;Hẻm B";50 51;;ks;\r\n;;;;;;\r\n',
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(roads[0].ways, [50, 51]);
  assert.equal(roads[0].altNames, 'Hẻm A;Hẻm B');
});

test('road CSV reports every invalid row', async () => {
  assert.match(await errorsOf('0,A,,50,,ks,,\n'), /Dòng 2: ma phải là số nguyên/u);
  assert.match(await errorsOf('1,A,,50,"10,106;11,106",ks,,\n'), /một trong hai cột/u);
  assert.match(await errorsOf('1,A,,,,ks,,\n'), /một trong hai cột/u);
  assert.match(await errorsOf('1,A,,,"106.67,10.78;106.68,10.78",ks,,\n'), /ngoài Việt Nam/u);
  assert.match(await errorsOf('1,A,,,"10.78,106.67",ks,,\n'), /ít nhất 2 điểm/u);
  assert.match(await errorsOf('1,A,,50,,,,\n'), /thiếu nguon/u);
  const errors = await errorsOf('1,A,,50,,ks,,\n1,B,,51,,ks,,\n2,C,,50,,ks,,\n');
  assert.match(errors, /ma 1 trùng dòng 2/u);
  assert.match(errors, /osm_way_id 50 trùng dòng 2/u);
  assert.match((await parseRoads('ma,ten\n')).errors[0], /thiếu cột/u);
});

test('naming an OSM way keeps its tags and nodes and can be undone', async () => {
  const [road] = await parse('1,Hẻm 5,Hẻm Năm,50,,ks,,\n');
  const plan = planChanges([road], { ways: [osmWay({ alt_name: 'Cũ' })] });
  const [way] = plan.modify;
  assert.deepEqual(way.nodes, [7, 8]);
  assert.equal(way.tags.name, 'Hẻm 5');
  assert.equal(way.tags.alt_name, 'Cũ');
  assert.equal(way.tags.alt_name_drs, 'Hẻm Năm');
  // Same CSV again: nothing to do.
  assert.equal(planChanges([road], { ways: [way] }).unchanged, 1);
  // Corrected name.
  const [renamed] = await parse('1,Hẻm 6,,50,,ks,,\n');
  assert.equal(planChanges([renamed], { ways: [way] }).modify[0].tags.name, 'Hẻm 6');
  const [removed] = await parse('1,,,50,,,x,\n');
  assert.deepEqual(
    planChanges([removed], { ways: [way] }).modify[0].tags,
    osmWay({ alt_name: 'Cũ' }).tags,
  );
});

test('a name from OSM is never replaced or removed', async () => {
  const ways = [osmWay({ name: 'Hẻm 5' })];
  const other = planChanges(await parse('1,Hẻm 9,,50,,ks,,\n'), { ways });
  assert.match(other.errors[0], /đã có tên "Hẻm 5"/u);
  const [way] = planChanges(await parse('1,Hẻm 5,Hẻm Năm,50,,ks,,\n'), { ways }).modify;
  const undone = planChanges(await parse('1,,,50,,,x,\n'), { ways: [way] });
  assert.equal(undone.modify[0].tags.name, 'Hẻm 5');
});

test('missing ways and ways that are not roads are errors', async () => {
  const roads = await parse('1,A,,50 51,,ks,,\n');
  const { errors } = planChanges(roads, {
    ways: [{ id: 50, nodes: [1], tags: { building: 'yes' } }],
  });
  assert.match(errors[0], /không phải là đường/u);
  assert.match(errors[1], /không có trong dữ liệu OSM/u);
});

test('a drawn road has stable IDs, drops stale nodes and can be deleted', async () => {
  const roads = await parse(NEW_ROAD);
  const [way] = planChanges(roads, { ways: [] }).create;
  assert.equal(way.id, WAY_BASE + 4);
  const saved = {
    ways: [{ ...way, nodes: way.nodes.map((node) => node.id) }],
    nodes: way.nodes,
  };
  assert.equal(planChanges(roads, saved).unchanged, 1);

  const longer = {
    ...saved,
    ways: [{ ...saved.ways[0], nodes: [...saved.ways[0].nodes, NODE_BASE + 4002] }],
  };
  assert.deepEqual(planChanges(roads, longer).create[0].staleNodes, [NODE_BASE + 4002]);

  const removed = await parse(NEW_ROAD.replace(',,\n', ',x,\n'));
  assert.equal(planChanges(removed, saved).remove[0].id, WAY_BASE + 4);
  // The row now names an OSM way instead: the drawn one goes away.
  const swapped = planChanges(await parse('4,Hẻm Mới,,50,,ks,,\n'), {
    ...saved,
    ways: [osmWay(), ...saved.ways],
  });
  assert.equal(swapped.remove.length, 1);
  assert.equal(swapped.modify.length, 1);
  // Another CSV leaves it alone.
  const other = planChanges(await parse('9,Khác,,50,,ks,,\n'), {
    ...saved,
    ways: [osmWay(), ...saved.ways],
  });
  assert.equal(other.remove.length, 0);
  assert.equal(other.outside, 1);
});

test('osmChange escapes text and lists nodes then ways in ascending ID order', () => {
  const osc = toOsmChange({
    create: [
      {
        id: WAY_BASE + 2,
        tags: { name: 'A & "B" <C>' },
        nodes: [{ id: NODE_BASE + 2000, lat: 107800000, lon: 1066700000 }],
        staleNodes: [NODE_BASE + 2001],
      },
    ],
    modify: [
      { id: 90, tags: {}, nodes: [1] },
      { id: 50, tags: {}, nodes: [1] },
    ],
    remove: [{ id: WAY_BASE + 1, nodes: [NODE_BASE + 1000] }],
  });
  const ids = [...osc.matchAll(/<(node|way) id="(\d+)"/gu)].map((match) => match[1] + match[2]);
  assert.deepEqual(ids, [
    'node' + (NODE_BASE + 1000),
    'node' + (NODE_BASE + 2000),
    'node' + (NODE_BASE + 2001),
    'way50',
    'way90',
    'way' + (WAY_BASE + 1),
    'way' + (WAY_BASE + 2),
  ]);
  assert.match(osc, /v="A &amp; &quot;B&quot; &lt;C&gt;"/u);
  assert.match(osc, /lat="10\.7800000" lon="106\.6700000"/u);
});
