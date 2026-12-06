(() => {
  const LEGACY_KNOWLEDGE_HASHES = Object.freeze({
    '#cambridge': '/tin-tuc/kien-thuc/cambridge-theo-khoi-lop-hay-nang-luc/',
    '#placement': '/tin-tuc/kien-thuc/chuan-bi-cho-buoi-kiem-tra-trinh-do/',
    '#progress': '/tin-tuc/kien-thuc/ba-dau-hieu-con-dang-tien-bo/',
  });

  function redirectLegacyKnowledgeHash() {
    const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
    const target = LEGACY_KNOWLEDGE_HASHES[window.location.hash];
    if (pathname === '/tin-tuc/kien-thuc' && target) {
      window.location.replace(target);
    }
  }

  function setupMobileNav() {
    const toggle = document.querySelector('.nav-toggle');
    const nav = document.getElementById('main-nav');
    if (!toggle || !nav) return;

    toggle.addEventListener('click', () => {
      const nextOpen = !nav.classList.contains('is-open');
      nav.classList.toggle('is-open', nextOpen);
      toggle.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    });
  }

  function setCopyStatus(button, message) {
    const status = button.parentElement?.querySelector('[data-copy-status]');
    if (status) {
      status.textContent = message;
    }
  }

  function setupCopyLink() {
    const button = document.querySelector('[data-copy-link]');
    if (!button) return;

    button.addEventListener('click', async () => {
      const url = button.getAttribute('data-copy-url') || window.location.href;
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        setCopyStatus(button, 'Vui lòng sao chép liên kết từ thanh địa chỉ.');
        return;
      }
      try {
        await navigator.clipboard.writeText(url);
        setCopyStatus(button, 'Đã sao chép liên kết bài viết.');
      } catch (error) {
        if (window.ThienUyTelemetry && typeof window.ThienUyTelemetry.capture === 'function') {
          window.ThienUyTelemetry.capture(error, { kind: 'handled', surface: 'news-copy-link' });
        }
        setCopyStatus(button, 'Không thể tự động sao chép, vui lòng sao chép từ thanh địa chỉ.');
      }
    });
  }

  redirectLegacyKnowledgeHash();
  setupMobileNav();
  setupCopyLink();
})();
