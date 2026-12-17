# clinicnotify.ca landing page

A static page in English (`index.html`) and French (`fr/index.html`), with shared `styles.css` and `favicon.svg`.
No build step, no trackers, no outside fonts or scripts.

**Keep it honest.** The page promises only what the code does today: the private patient page, estimates as a range,
the messages patients get, the 8-week "still need it?" check, the two-hour callback window, deletion after 90 days
without activity (never while on the list), encrypted contact details, English and French, and STOP/ARRET. It also
says the product is a prototype not yet used with real patients. Update the page whenever any of that changes.
Don't add compliance claims (PHIPA, SOC 2 and so on) or prices until they're real.

## Preview locally

```
python -m http.server 5300 --directory landing
```

Then open http://localhost:5300 (French: http://localhost:5300/fr/).

## Publishing it (Vercel, free Hobby plan)

The Hobby plan is for personal, non-commercial projects. If clinics ever pay for this, move to a paid plan or another host.

1. In Vercel, choose **Add New → Project** and import `clinic-notify` from GitHub.
2. Set **Root Directory** to `landing` and the framework to **Other**, with no build command. Deploy, and check the
   `something.vercel.app` address it gives you, including `/fr/`.
3. In the project's **Settings → Domains**, add `clinicnotify.ca` and `www.clinicnotify.ca`. Vercel shows the DNS
   records it wants.
4. In Namecheap, open **Domain List → clinicnotify.ca → Manage → Advanced DNS** and add exactly those records (usually an
   **A Record** for `@` and a **CNAME Record** for `www`).
   **Leave everything else alone:** the SendGrid records (`em8083`, `s1._domainkey`, `s2._domainkey`, `_dmarc`)
   and the email forwarding for hello@ and security@.
5. Back in Vercel, wait for both domains to show as valid. HTTPS is set up automatically.

After that, every push to `main` that changes `landing/` updates the site on its own.
