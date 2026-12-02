// node tests/van_certs_test.mjs — Amazon van certification rules (Jose 2026-11-11): EDV covers CDV.
import assert from 'node:assert/strict';
import { canDrive, certIndex, certLabel } from '../public/app/lib/van-certs.js';

assert.equal(canDrive('EDV', 'EDV'), true);
assert.equal(canDrive('EDV', 'CDV'), true, 'EDV covers CDV');
assert.equal(canDrive('CDV', 'CDV'), true);
assert.equal(canDrive('CDV', 'EDV'), false);
assert.equal(canDrive('', 'CDV'), false);
assert.equal(canDrive(null, 'EDV'), false);
assert.equal(canDrive('', ''), true, 'any van needs nothing');
assert.equal(certLabel('EDV'), 'EDV + CDV');

const look = certIndex({
  'Mark Christian Barker': { tid: 'AIJ8GCPWCPV4O', cert: 'EDV' },
  'Ryan Anthony Talbert': { tid: 'A2YUNLWXFQHE4P', cert: 'CDV' },
  'Donald Gene nay': { tid: 'A27EXHKWPGB868', cert: '' },
  'Pat Old': { tid: 'T1' },                                    // before the cloud wrote certs
  'Sam A Lee': { tid: 'T2', cert: 'EDV' }, 'Sam B Lee': { tid: 'T3', cert: 'CDV' },
});
assert.equal(look('anything', 'AIJ8GCPWCPV4O'), 'EDV', 'Transporter ID first');
assert.equal(look('Ryan  anthony TALBERT'), 'CDV', 'exact name, case and spaces folded');
assert.equal(look('Ryan Talbert'), 'CDV', 'first|last when only one person has it');
assert.equal(look('Donald Gene Nay'), '');
assert.equal(look('Pat Old'), '');
assert.equal(look('Sam Lee'), null, 'two people share first|last with different certs: no guess');
assert.equal(look('Nobody Here'), null);

// 2026-12-02: a driver's other names (driverInfo aliases — roster old names, Route Tracker spellings). Made-up names.
const al = certIndex({
  'Abigail Rae Morrow': { tid: 'TM1', cert: 'EDV', aliases: ['Gale Morrow'] },
  'Wes Lea Newer': { tid: 'TW', cert: 'CDV', aliases: ['Wes Lea Older'] },
  'Kim A Pratt': { tid: 'K1', cert: 'EDV', aliases: ['Kip Shared'] }, 'Kim B Pratt': { tid: 'K2', cert: 'CDV', aliases: ['Kip Shared'] },
  'Ola Own': { tid: 'O1', cert: 'EDV', aliases: ['Kim Pratt', 'Wes Newer'] },
});
assert.equal(al('Gale Morrow'), 'EDV', 'an alias, exact');
assert.equal(al('gale  MORROW'), 'EDV', 'an alias, folded');
assert.equal(al('Wes Older'), 'CDV', 'first|last of an alias');
assert.equal(al('Kip Shared'), null, 'an alias two drivers share: nobody');
assert.equal(al('Kim Pratt'), null, "another driver's first|last is never an alias (and two Kim Pratts: no guess)");
assert.equal(al('Wes Newer'), 'CDV', "an alias that is another driver's first|last stays that driver's");
assert.equal(al('Gale Morrow', 'K2'), 'CDV', 'Transporter ID still first');
console.log('van_certs_test: ok');
