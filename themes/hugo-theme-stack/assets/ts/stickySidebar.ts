/// Sticky sidebars stop below the sticky Header. A sidebar taller than the space below it
/// scrolls up with the last part of the page, so its bottom shows when the page ends.
///
/// The sizes are measured only when they can change (resize, the sidebar, the Header or the
/// page growing). The scroll handler does arithmetic on the cached values and writes the
/// property only when it changes: reading sizes on every scroll event forces a layout in the
/// middle of the scroll.
export function setupStickySidebar() {
    document.querySelectorAll('.sidebar.sticky').forEach((element) => {
        const sidebar = element as HTMLElement;
        if (sidebar.dataset.stackStickyReady === 'true') return;

        sidebar.dataset.stackStickyReady = 'true';

        let stickyTop = 0;
        let overflow = 0;
        let revealStart = 0;
        let lastTop = '';
        let observer: ResizeObserver | null = null;

        const apply = () => {
            const revealProgress = overflow > 0
                ? Math.min(Math.max(window.scrollY - revealStart, 0), overflow)
                : 0;
            const top = `${stickyTop - revealProgress}px`;

            if (top === lastTop) return;
            lastTop = top;
            sidebar.style.setProperty('--sidebar-sticky-top', top);
        };

        const measure = () => {
            const header = document.querySelector('[data-site-header]') as HTMLElement | null;
            const headerStyle = header ? window.getComputedStyle(header) : null;
            stickyTop = headerStyle?.position === 'sticky'
                ? (header?.getBoundingClientRect().height || 0) + (Number.parseFloat(headerStyle.top) || 0) + 12
                : 0;

            const availableHeight = Math.max(0, window.innerHeight - stickyTop);
            overflow = sidebar.offsetHeight - availableHeight;

            const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
            revealStart = Math.max(0, maxScroll - overflow);

            apply();
        };

        const onScroll = () => {
            if (!sidebar.isConnected) {
                teardown();
                return;
            }
            apply();
        };

        const onResize = () => {
            if (!sidebar.isConnected) {
                teardown();
                return;
            }
            measure();
        };

        /// Soft navigation replaces the page shell, sidebar included; the new sidebar gets
        /// its own setup, and the old one's listeners go with the first event after that.
        function teardown() {
            window.removeEventListener('scroll', onScroll);
            window.removeEventListener('resize', onResize);
            observer?.disconnect();
        }

        measure();
        window.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', onResize);

        if ('ResizeObserver' in window) {
            observer = new ResizeObserver(onResize);
            observer.observe(sidebar);
            /// The page height (images, comments loading in) moves where the reveal starts.
            observer.observe(document.body);

            const header = document.querySelector('[data-site-header]');
            if (header) observer.observe(header);
        }
    });
}
