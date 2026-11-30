import type { BrowserContext, Page } from 'playwright';
import type { TabView } from '../render/browser.ts';
import type { TabEvent, TimelineEvent } from '../types.ts';

const TITLE_BINDING = '__autokastTitle';

/**
 * Page script: reports the title of the top document each time it changes.
 */
function titleProbe(binding: string): void {
  if (window !== window.top) {
    return;
  }
  let last: string | undefined;
  const report = () => {
    if (document.title === last) {
      return;
    }
    last = document.title;
    const send = (window as unknown as Record<string, unknown>)[binding];
    if (typeof send === 'function') {
      Promise.resolve(send(last)).catch(() => {});
    }
  };
  const watch = () => {
    report();
    new MutationObserver(report).observe(document.head ?? document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  };
  if (document.readyState === 'loading') {
    addEventListener('DOMContentLoaded', watch, { once: true });
  } else {
    watch();
  }
}

/**
 * Text of a tab: the title of its page, else its address, as in a browser.
 */
export function tabLabel(title: string, url: string): string {
  const text = title.trim();
  if (text) {
    return text;
  }
  return !url || url === 'about:blank' ? 'New Tab' : url.replace(/^https?:\/\//, '');
}

interface Tab {
  id: number;
  page: Page;
  opener?: Tab;
  title: string;
  url: string;
  /**
   * True once the timeline has the tab: its title changes go to the timeline from then.
   */
  shown: boolean;
}

/**
 * What the tabs need from the recording.
 */
export interface TabsHost {
  now(): number;
  push(event: TimelineEvent): void;
  /**
   * Makes the capture, the mouse and the cursor style follow the page of the active tab.
   */
  follow(page: Page): Promise<void>;
}

/**
 * A new tab that a Cast call waits for.
 */
export interface TabClaim {
  wait(timeout: number): Promise<Page>;
  cancel(): void;
}

/**
 * The tabs of the browser window: the first page and the tabs that the script opens. The
 * capture follows the active tab. A page that the app opens without `cast.newTab` stays out
 * of the video, so that scripts without tabs record as before.
 */
export class Tabs {
  private readonly context: BrowserContext;
  /**
   * The open tabs in the order of the tab strip, and the same tabs from the least to the
   * most recently active.
   */
  private readonly order: Tab[] = [];
  private readonly recent: Tab[] = [];
  private host?: TabsHost;
  private nextId = 0;
  private claim?: (page: Page) => void;
  private queue: Promise<unknown> = Promise.resolve();
  private stopped = false;

  constructor(context: BrowserContext) {
    this.context = context;
  }

  /**
   * Installs the title probe. Call before the first page is created.
   */
  async install(): Promise<void> {
    await this.context.exposeBinding(TITLE_BINDING, (source, title: unknown) => {
      const tab = this.find(source.page);
      if (tab && source.frame === source.page.mainFrame() && typeof title === 'string') {
        this.setTitle(tab, title);
      }
    });
    await this.context.addInitScript(titleProbe, TITLE_BINDING);
  }

  /**
   * Starts the tabs with `page` as the first tab, at record time 0.
   */
  async start(page: Page, host: TabsHost): Promise<void> {
    this.host = host;
    const tab = this.add(page, 0);
    tab.title = tabLabel(await page.title().catch(() => ''), tab.url);
    tab.shown = true;
    host.push({ type: 'tab', t: 0, action: 'open', tab: tab.id, index: 0, title: tab.title });
    host.push({ type: 'url', t: 0, url: tab.url });
    this.recent.push(tab);
    this.context.on('page', (opened) => {
      const claim = this.claim;
      if (claim) {
        this.claim = undefined;
        claim(opened);
      }
    });
  }

  /**
   * Ends the recording of tab changes: the browser closes its pages after it.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.idle();
  }

  /**
   * Resolves once the tab changes that started have ended.
   */
  idle(): Promise<void> {
    return this.queue.then(() => {});
  }

  get active(): Page {
    return this.recent[this.recent.length - 1].page;
  }

  get pages(): Page[] {
    return this.order.map((tab) => tab.page);
  }

  /**
   * The tabs as the tab strip shows them at rest.
   */
  views(): TabView[] {
    const active = this.recent[this.recent.length - 1];
    return this.order.map((tab) => ({
      id: tab.id,
      title: tab.title,
      size: 1,
      active: tab === active ? 1 : 0,
    }));
  }

  idOf(page: Page): number | undefined {
    return this.find(page)?.id;
  }

  /**
   * Takes the next page that opens, so that it does not become a tab by itself.
   */
  expect(): TabClaim {
    let resolve!: (page: Page) => void;
    const opened = new Promise<Page>((done) => (resolve = done));
    this.claim = resolve;
    return {
      wait: async (timeout) => {
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `No new tab opened within ${timeout} ms. The function of cast.newTab(fn) ` +
                    `must make the page open a tab, for example with a click on a link ` +
                    `that has target="_blank".`,
                ),
              ),
            timeout,
          );
        });
        try {
          return await Promise.race([opened, late]);
        } finally {
          clearTimeout(timer);
          if (this.claim === resolve) {
            this.claim = undefined;
          }
        }
      },
      cancel: () => {
        if (this.claim === resolve) {
          this.claim = undefined;
        }
      },
    };
  }

  /**
   * Adds a page as a new tab and selects it. A page that another tab opened goes next to
   * that tab, as in a browser; other pages go at the end.
   */
  open(page: Page): Promise<void> {
    return this.run(async () => this.openTab(page));
  }

  /**
   * Opens an empty tab at the end of the tab strip and selects it.
   */
  async create(): Promise<Page> {
    const claim = this.expect();
    try {
      const page = await this.context.newPage();
      await this.open(page);
      return page;
    } finally {
      claim.cancel();
    }
  }

  select(page: Page): Promise<void> {
    return this.run(async () => {
      const tab = this.find(page);
      if (!tab) {
        throw new Error('That page is not an open tab.');
      }
      if (tab === this.recent[this.recent.length - 1]) {
        return;
      }
      await this.activate(tab, 'select');
    });
  }

  /**
   * Closes a tab. When it is the active tab, the tab that was active before it becomes
   * the active tab first, so that the capture never shows a closed page.
   */
  close(page: Page): Promise<void> {
    return this.run(async () => {
      const tab = this.find(page);
      if (!tab) {
        throw new Error('That page is not an open tab.');
      }
      if (this.order.length === 1) {
        throw new Error('cast.closeTab() cannot close the last tab.');
      }
      await this.removeTab(tab);
      await page.close();
    });
  }

  private async openTab(page: Page): Promise<void> {
    if (this.find(page) || page.isClosed()) {
      return;
    }
    const opener = this.find(await page.opener().catch(() => null));
    let index = this.order.length;
    if (opener) {
      index = this.order.indexOf(opener) + 1;
      while (index < this.order.length && this.order[index].opener === opener) {
        index++;
      }
    }
    const tab = this.add(page, index, opener);
    tab.title = tabLabel(await page.title().catch(() => ''), tab.url);
    await this.activate(tab, 'open');
  }

  private add(page: Page, index: number, opener?: Tab): Tab {
    const tab: Tab = { id: this.nextId++, page, opener, title: '', url: page.url(), shown: false };
    this.order.splice(index, 0, tab);
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame() || frame.url() === tab.url) {
        return;
      }
      tab.url = frame.url();
      if (this.host && this.recent[this.recent.length - 1] === tab) {
        this.host.push({ type: 'url', t: this.host.now(), url: tab.url });
      }
    });
    page.on('close', () => {
      void this.run(async () => {
        if (!this.stopped && this.order.includes(tab)) {
          await this.removeTab(tab);
        }
      }).catch(() => {});
    });
    return tab;
  }

  /**
   * Makes a tab the active tab. The tab strip and the address bar change when the capture
   * shows the page of the tab.
   */
  private async activate(tab: Tab, action: 'open' | 'select'): Promise<void> {
    const host = this.host!;
    const at = this.recent.indexOf(tab);
    if (at >= 0) {
      this.recent.splice(at, 1);
    }
    this.recent.push(tab);
    await host.follow(tab.page);
    const t = host.now();
    const event: TabEvent =
      action === 'open'
        ? { type: 'tab', t, action, tab: tab.id, index: this.order.indexOf(tab), title: tab.title }
        : { type: 'tab', t, action, tab: tab.id };
    tab.shown = true;
    host.push(event);
    // A new empty tab has an empty address bar, as in a browser.
    host.push({ type: 'url', t, url: tab.url === 'about:blank' ? '' : tab.url });
  }

  private async removeTab(tab: Tab): Promise<void> {
    const host = this.host!;
    const active = this.recent[this.recent.length - 1] === tab;
    this.order.splice(this.order.indexOf(tab), 1);
    this.recent.splice(this.recent.indexOf(tab), 1);
    for (const other of this.order) {
      if (other.opener === tab) {
        other.opener = undefined;
      }
    }
    if (active && this.recent.length > 0) {
      await this.activate(this.recent[this.recent.length - 1], 'select');
    }
    host.push({ type: 'tab', t: host.now(), action: 'close', tab: tab.id });
  }

  private setTitle(tab: Tab, title: string): void {
    const label = tabLabel(title, tab.url);
    if (label === tab.title || !this.host || this.stopped || !this.order.includes(tab)) {
      return;
    }
    tab.title = label;
    if (tab.shown) {
      this.host.push({
        type: 'tab',
        t: this.host.now(),
        action: 'title',
        tab: tab.id,
        title: label,
      });
    }
  }

  private find(page: Page | null): Tab | undefined {
    return page ? this.order.find((tab) => tab.page === page) : undefined;
  }

  /**
   * Runs the changes of the tabs one at a time: each one moves the capture.
   */
  private run<T>(change: () => Promise<T>): Promise<T> {
    const result = this.queue.then(change);
    this.queue = result.catch(() => {});
    return result;
  }
}
