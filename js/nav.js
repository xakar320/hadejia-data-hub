// =====================================================================
// js/nav.js — shared hamburger navigation drawer
// Drop this + css/nav.css into any page (after js/supabase.js) and it
// injects a hamburger button + slide-in menu automatically. No HTML
// markup changes needed on the page itself.
// =====================================================================

// -------------------------------------------------------------------
// FILL THESE IN when you have them — leave blank to hide that option
// in the Contact Support popup.
// -------------------------------------------------------------------
const HDH_SUPPORT_WHATSAPP = '2347045102222';   // e.g. '2348012345678' (no + or spaces)
const HDH_SUPPORT_EMAIL = 'hadejiadatahub@gmail.com';      // e.g. 'support@hadejiadatahub.com'

const HDH_NAV_LINKS = [
    { href: 'dashboard.html',   icon: '🏠', label: 'Dashboard' },
    { href: 'fund-wallet.html', icon: '💰', label: 'Fund Wallet' },
    { href: 'data.html',        icon: '📶', label: 'Buy Data' },
    { href: 'airtime.html',     icon: '📱', label: 'Buy Airtime' },
    { href: 'voice.html',       icon: '☎️', label: 'Buy Voice Bundle' },
    { href: 'epins.html',       icon: '🎟️', label: 'Recharge ePINs' },
    { href: 'cable.html',       icon: '📺', label: 'Cable TV' },
    { href: 'electricity.html', icon: '⚡', label: 'Electricity' },
    { href: 'transactions.html',icon: '🧾', label: 'Transaction History' },
    { href: 'debts.html',       icon: '📚', label: 'Debts Book' },
    { href: 'identity.html',    icon: '🪪', label: 'Identity Verification' },
    { href: 'studio.html',      icon: '🎨', label: 'Creative Studio' },
    { href: 'crypto.html',      icon: '📈', label: 'Crypto Trading' },
    { href: 'verification-history.html', icon: '📂', label: 'Verification History' },
    { href: 'profile.html',     icon: '👤', label: 'Profile' }
];

function hdhBuildNav() {
    // Toggle button
    const toggle = document.createElement('button');
    toggle.id = 'hdh-nav-toggle';
    toggle.setAttribute('aria-label', 'Open menu');
    const burger = `
        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M2.5 5.5H17.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <path d="M2.5 10H17.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
            <path d="M2.5 14.5H17.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        </svg>`;
    // The menu button shows the company logo; a small ≡ badge tells people it opens the menu.
    // If the logo cannot load, it falls back to the plain ≡ button.
    if (!document.getElementById('hdh-nav-logo-style')) {
        const st = document.createElement('style');
        st.id = 'hdh-nav-logo-style';
        st.textContent = '#hdh-nav-toggle.has-logo{width:54px;height:54px;padding:0;background:#1B2540;border:2px solid #C6F135;overflow:visible;}' +
            '#hdh-nav-toggle.has-logo img{width:100%;height:100%;border-radius:50%;display:block;object-fit:cover;}' +
            '#hdh-nav-toggle .hdh-nav-badge{position:absolute;right:-5px;bottom:-5px;width:22px;height:22px;border-radius:50%;background:#C6F135;color:#1B2540;display:flex;align-items:center;justify-content:center;box-shadow:0 1px 4px rgba(0,0,0,.4);}' +
            '#hdh-nav-toggle .hdh-nav-badge svg{width:12px;height:12px;}';
        document.head.appendChild(st);
    }
    toggle.className = 'has-logo';
    toggle.innerHTML = '<img src="/icons/icon-192.png" alt="Hadejia Data Hub" draggable="false"><span class="hdh-nav-badge">' + burger + '</span>';
    const logoImg = toggle.querySelector('img');
    logoImg.addEventListener('error', function () { toggle.className = ''; toggle.innerHTML = burger; });
    document.body.appendChild(toggle);

    // Backdrop
    const backdrop = document.createElement('div');
    backdrop.id = 'hdh-nav-backdrop';
    document.body.appendChild(backdrop);

    // Drawer
    const drawer = document.createElement('div');
    drawer.id = 'hdh-nav-drawer';

    const currentPage = location.pathname.split('/').pop() || 'index.html';

    const linksHtml = HDH_NAV_LINKS.map(link => `
        <a class="hdh-nav-link${link.href === currentPage ? ' active' : ''}" href="${link.href}">
            <span class="icon">${link.icon}</span>
            <span>${link.label}</span>
        </a>
    `).join('');

    drawer.innerHTML = `
        <div class="hdh-nav-header">
            <div class="brand">Hadejia Data Hub</div>
            <div class="user-email" id="hdh-nav-user-email">Loading…</div>
        </div>
        <nav>
            ${linksHtml}
            <div class="hdh-nav-divider"></div>
            <a class="hdh-nav-link" href="#" id="hdh-nav-support-link">
                <span class="icon">💬</span>
                <span>Contact Support</span>
            </a>
        </nav>
        <div class="hdh-nav-footer">
            <button class="hdh-nav-logout" id="hdh-nav-logout-btn">Logout</button>
        </div>
    `;
    document.body.appendChild(drawer);

    // Support modal
    const supportBackdrop = document.createElement('div');
    supportBackdrop.id = 'hdh-support-backdrop';
    supportBackdrop.innerHTML = `
        <div id="hdh-support-modal">
            <h3>Contact Support</h3>
            <p>Need help with a transaction or your account? Reach us here:</p>
            <div id="hdh-support-options"></div>
            <button class="hdh-support-close" id="hdh-support-close-btn">Close</button>
        </div>
    `;
    document.body.appendChild(supportBackdrop);

    // ---- open/close behavior ----
    function openDrawer() {
        drawer.classList.add('open');
        backdrop.classList.add('open');
    }
    function closeDrawer() {
        drawer.classList.remove('open');
        backdrop.classList.remove('open');
    }

    toggle.addEventListener('click', openDrawer);
    backdrop.addEventListener('click', closeDrawer);

    // ---- logout ----
    document.getElementById('hdh-nav-logout-btn').addEventListener('click', async () => {
        if (typeof client !== 'undefined') {
            await client.auth.signOut();
        }
        location.href = 'index.html';
    });

    // ---- contact support ----
    document.getElementById('hdh-nav-support-link').addEventListener('click', (e) => {
        e.preventDefault();
        closeDrawer();

        const optionsBox = document.getElementById('hdh-support-options');
        optionsBox.innerHTML = '';

        if (HDH_SUPPORT_WHATSAPP) {
            const a = document.createElement('a');
            a.className = 'hdh-support-row';
            a.href = `https://wa.me/${HDH_SUPPORT_WHATSAPP}`;
            a.target = '_blank';
            a.innerHTML = `<span>💬</span><span>Chat on WhatsApp</span>`;
            optionsBox.appendChild(a);
        }

        if (HDH_SUPPORT_EMAIL) {
            const a = document.createElement('a');
            a.className = 'hdh-support-row';
            a.href = `mailto:${HDH_SUPPORT_EMAIL}`;
            a.innerHTML = `<span>✉️</span><span>${HDH_SUPPORT_EMAIL}</span>`;
            optionsBox.appendChild(a);
        }

        if (!HDH_SUPPORT_WHATSAPP && !HDH_SUPPORT_EMAIL) {
            const p = document.createElement('p');
            p.style.cssText = 'font-size:13px;color:#4A564E;';
            p.textContent = 'Support contact details have not been set up yet.';
            optionsBox.appendChild(p);
        }

        supportBackdrop.classList.add('open');
    });

    document.getElementById('hdh-support-close-btn').addEventListener('click', () => {
        supportBackdrop.classList.remove('open');
    });
    supportBackdrop.addEventListener('click', (e) => {
        if (e.target.id === 'hdh-support-backdrop') supportBackdrop.classList.remove('open');
    });

    // ---- fill in the current user's email once we know it ----
    if (typeof client !== 'undefined') {
        client.auth.getSession().then(({ data }) => {
            const emailEl = document.getElementById('hdh-nav-user-email');
            if (data && data.session && data.session.user) {
                emailEl.textContent = data.session.user.email || '';
                hdhAddAdminLink(data.session.user.id);
            } else {
                emailEl.textContent = '';
            }
        });
    }
}

// Admin shortcut at the bottom of the menu. Only people whose role is admin/superadmin ever see it.
// (This is just a shortcut: admin.html and the admin API check the role again on their own.)
async function hdhAddAdminLink(userId) {
    try {
        const footer = document.querySelector('#hdh-nav-drawer .hdh-nav-footer');
        if (!footer) return;
        const here = location.pathname.split('/').pop();
        const mk = (id, href, icon, text, mb) => {
            if (document.getElementById(id)) return null;
            const a = document.createElement('a');
            a.id = id; a.className = 'hdh-nav-link' + (here === href ? ' active' : ''); a.href = href; a.style.marginBottom = mb || '6px';
            a.innerHTML = '<span class="icon">' + icon + '</span><span>' + text + '</span>';
            return a;
        };
        const ref = footer.firstChild;                        // new links go above the email and Logout, in this order
        const add = (els) => els.filter(Boolean).forEach(el => footer.insertBefore(el, ref));
        // everybody: API Access (he asks for it there, you approve it in API Users)
        add([mk('hdh-nav-api-link', 'api.html', '🔌', 'API Access')]);
        const { data: profile } = await client.from('users').select('role').eq('id', userId).maybeSingle();
        if (!profile || !['admin', 'superadmin'].includes(profile.role)) return;
        // admins only. Admin is the last one, right above Logout
        add([mk('hdh-nav-notes-link', 'notes.html', '📒', 'Notes'), mk('hdh-nav-epins-link', 'epins-admin.html', '🗃️', 'ePINs Stock'), mk('hdh-nav-apiusers-link', 'api-users.html', '🔑', 'API Users'), mk('hdh-nav-admin-link', 'admin.html', '🛠️', 'Admin', '10px')]);
    } catch (e) { /* no extra links if the role cannot be read */ }
}

window.addEventListener('load', hdhBuildNav);
