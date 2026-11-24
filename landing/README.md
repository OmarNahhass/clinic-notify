# clinicnotify.ca landing page

A static page in English (`index.html`) and French (`fr/index.html`), with shared `styles.css` and `favicon.svg`.
No build step, no trackers, no outside fonts or scripts.

**Keep it honest.** The page promises only what the code does today: a two-hour callback window, 90-day deletion,
encrypted contact details, English and French, and STOP/ARRET. Update the page whenever any of that changes.
Don't add compliance claims (PHIPA, SOC 2 and so on) or prices until they're real.

## Preview locally

```
python -m http.server 5300 --directory landing
```

Then open http://localhost:5300 (French: http://localhost:5300/fr/).

## Publishing it (Netlify, free plan)

1. Sign up at netlify.com with GitHub, then choose **Add new site → Import an existing project → GitHub → clinic-notify**.
2. Set **Base directory** to `landing`, leave the **Build command** empty, and set **Publish directory** to `landing`.
   Deploy, and check the `something.netlify.app` address it gives you.
3. Go to **Domain management → Add a domain** and enter `clinicnotify.ca`. Netlify shows the DNS records it wants.
4. In Namecheap, open **Domain List → clinicnotify.ca → Manage → Advanced DNS**:
   - Delete the **URL Redirect Record** for `@` and the **CNAME** for `www` (the Namecheap parking page).
   - Add an **ALIAS Record**: Host `@`, Value `apex-loadbalancer.netlify.com`.
   - Add a **CNAME Record**: Host `www`, Value `<your-site>.netlify.app`.
   - **Leave everything else alone:** the SendGrid records (`em8083`, `s1._domainkey`, `s2._domainkey`, `_dmarc`)
     and the email forwarding for hello@ and security@.
5. Back in Netlify, wait for the domain to verify, then turn on HTTPS (Let's Encrypt; it's free and usually automatic).

After that, every push that changes `landing/` updates the site on its own.
