import licences from '../../models/ortixLicences.json';

const find = (name: string) => licences.components.find(c => c.name.startsWith(name));

describe('Ortix licences screen data', () => {
  it('names the GPL code that makes the whole app GPL-3', () => {
    for (const name of ['Ortix Wallet', 'Tor (', 'kbls', 'breez/refcount']) {
      expect(find(name)?.licence).toMatch(/^GPL-3\.0/);
      expect(licences.texts[find(name)!.text!]).toContain('GNU GENERAL PUBLIC LICENSE');
    }
    expect(find('LND (')?.licence).toBe('MIT');
  });

  it('has no test library left, and a licence for every component', () => {
    expect(licences.components.filter(c => /^(junit|org\.junit|org\.hamcrest)/.test(c.name))).toEqual([]);
    expect(licences.components.filter(c => !c.licence)).toEqual([]);
  });

  it('covers the Java libraries the app declares', () => {
    const gradle = require('fs').readFileSync('android/app/build.gradle', 'utf8');
    const declared = [...gradle.matchAll(/^\s+implementation[ (]+'([\w.-]+:[\w.-]+):[\w.]+'/gm)].map(m => m[1]);
    expect(declared.length).toBeGreaterThan(10);
    const listed = licences.components.map(c => c.name);
    // Gradle resolves a multiplatform artifact to its -jvm or -android variant
    expect(declared.filter(d => !listed.some(n => n === d || n === `${d}-jvm` || n === `${d}-android`))).toEqual([]);
  });
});
