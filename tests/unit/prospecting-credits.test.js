import { describe, expect, it } from 'vitest';
import { footerCredit, footerHtml } from '../../scripts/prospecting/crawl_signals.mjs';

const page = (footer, body = '<main><h1>Welcome</h1><p>Website design by appointment? No: we are a dental practice.</p></main>') =>
  `<!doctype html><html><head><title>Smile Dental</title><script>var x = "Website by Nobody";</script></head><body>${body}${footer}</body></html>`;

describe('footer credits', () => {
  it('reads a linked "Website by" credit and ignores the platform beside it', () => {
    const html = page(`<footer class="site-footer"><div class="container"><p>&copy; 2024 Smile Dental. All rights reserved.</p>
      <p class="credits">Website by <a href="https://www.acmedigital.com/?utm_source=client" target="_blank" rel="nofollow">Acme Digital</a> |
      Powered by <a href="https://wordpress.org/">WordPress</a></p></div></footer>`);
    expect(footerCredit(html, 'smiledental.com')).toEqual({ agency: 'Acme Digital', link: 'https://www.acmedigital.com/?utm_source=client', phrase: 'Website by Acme Digital' });
  });

  it('reads "Designed & Developed by" with the name split across tags', () => {
    const html = page(`<footer><div id="copyright">Copyright © 2023 Hill Country Hospice &nbsp;·&nbsp; Designed &amp; Developed by
      <a href="https://bluefoxweb.com"><span class="brand">Blue Fox</span> <strong>Web Studio</strong></a></div></footer>`);
    expect(footerCredit(html, 'hillcountryhospice.org')).toMatchObject({ agency: 'Blue Fox Web Studio', link: 'https://bluefoxweb.com' });
  });

  it('reads an unlinked credit in plain text', () => {
    const html = page('<div class="copyright">© 2022 Peak Physical Therapy | Site by Granite Creative Co. | Privacy Policy</div>');
    expect(footerCredit(html, 'peakpt.com')).toMatchObject({ agency: 'Granite Creative Co', link: '' });
  });

  it('takes "Powered by" when it names an agency, not a platform', () => {
    expect(footerCredit(page('<footer>Powered by <a href="https://www.godaddy.com">GoDaddy Website Builder</a></footer>'), 'x.com')).toBeNull();
    expect(footerCredit(page('<footer>Powered by <a href="https://wix.com">Wix.com</a></footer>'), 'x.com')).toBeNull();
    expect(footerCredit(page('<footer>Proudly powered by WordPress | Theme: Astra</footer>'), 'x.com')).toBeNull();
    expect(footerCredit(page('<footer>Powered by Squarespace</footer>'), 'x.com')).toBeNull();
    expect(footerCredit(page('<footer>Powered by <a href="https://redrockmarketing.com">Red Rock Marketing</a></footer>'), 'x.com')).toMatchObject({ agency: 'Red Rock Marketing' });
  });

  it('ignores a credit to the site itself, template platforms, and text outside the footer', () => {
    expect(footerCredit(page('<footer>Website by <a href="https://smiledental.com/about">Smile Dental</a></footer>'), 'smiledental.com')).toBeNull();
    expect(footerCredit(page('<footer>Website powered by <a href="https://www.prosites.com">ProSites</a></footer>'), 'x.com')).toBeNull();
    expect(footerCredit(page('<footer><p>© 2024 Smile Dental</p></footer>'), 'smiledental.com')).toBeNull();
    expect(footerCredit('', 'x.com')).toBeNull();
  });

  it('falls back to a copyright block, or the end of the page, when there is no <footer>', () => {
    expect(footerHtml('<div>top</div><div class="copyright-bar">credit</div>')).toContain('credit');
    const long = `<div>${'x'.repeat(1000)}</div><p>Web design by Lone Star Sites</p>`;
    expect(footerCredit(long, 'x.com')).toMatchObject({ agency: 'Lone Star Sites' });
  });
});
