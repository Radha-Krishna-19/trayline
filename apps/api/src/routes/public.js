import { Router } from 'express';
import { publicOrgParams, publicVendorParams } from '@trayline/shared';
import { validate } from '../middleware/validate.js';
import { AppError } from '../lib/AppError.js';
import { MenuItem, Org, Vendor } from '../models/index.js';
import { isOpenAt } from '../lib/openingHours.js';
import { refreshDailyStock } from '../services/menuService.js';

// ─────────────────────────────────────────────────────────────────────────────
// The public QR menu: /o/:orgSlug/v/:vendorSlug on the web app calls these.
// NO login. Shown only if the org is ACTIVE (approved) and allows public
// browsing; hospitals keep it off by default. Anything else → 404, so a
// private org looks exactly like a missing one.
//
// Read-only and minimal: names, prices, diet info, open/closed. No staff,
// no stock counts, no ids beyond what the ordering page needs.
// ─────────────────────────────────────────────────────────────────────────────

const notFound = () => new AppError({ status: 404, code: 'NOT_FOUND', message: 'Not found' });

async function findPublicOrg(slug) {
  const org = await Org.findOne({ slug });
  if (!org?.isActive || !org.publicBrowsing) throw notFound();
  return org;
}

/** What a customer must see to trust the page (fake-QR defence, SPEC §2). */
const orgView = (org) => ({ name: org.name, slug: org.slug, type: org.type, verified: true });

export function createPublicRouter({ now = () => new Date() } = {}) {
  const router = Router();

  router.get('/orgs/:orgSlug', validate({ params: publicOrgParams }), async (req, res) => {
    const org = await findPublicOrg(req.valid.params.orgSlug);
    const vendors = await Vendor.find({ orgId: org._id, isActive: true }).sort({ name: 1 });
    const at = now();
    res.json({
      org: orgView(org),
      vendors: vendors.map((v) => ({
        name: v.name,
        slug: v.slug,
        description: v.description,
        imageUrl: v.imageUrl ?? null,
        openNow: isOpenAt(v, at, org.timezone),
      })),
    });
  });

  router.get(
    '/orgs/:orgSlug/vendors/:vendorSlug',
    validate({ params: publicVendorParams }),
    async (req, res) => {
      const org = await findPublicOrg(req.valid.params.orgSlug);
      const vendor = await Vendor.findOne({
        orgId: org._id,
        slug: req.valid.params.vendorSlug,
        isActive: true,
      });
      if (!vendor) throw notFound();

      const at = now();
      const items = await MenuItem.find({ orgId: org._id, vendorId: vendor._id }).sort({
        category: 1,
        name: 1,
      });
      await Promise.all(items.map((i) => refreshDailyStock(i, org.timezone, at)));
      const openNow = isOpenAt(vendor, at, org.timezone);

      res.json({
        org: orgView(org),
        vendor: {
          name: vendor.name,
          slug: vendor.slug,
          description: vendor.description,
          imageUrl: vendor.imageUrl ?? null,
          fssaiLicence: vendor.fssaiLicence ?? null,
          hours: vendor.hours.map(({ day, open, close }) => ({ day, open, close })),
          openNow,
          acceptingOrders: openNow && !vendor.ordersPaused,
        },
        items: items.map((i) => ({
          id: i._id.toString(),
          name: i.name,
          description: i.description,
          pricePaise: i.pricePaise,
          imageUrl: i.imageUrl ?? null,
          category: i.category,
          isVeg: i.isVeg,
          tags: i.tags,
          soldOut: !i.isAvailable || i.stockLeft === 0,
        })),
        allergenNote: 'Allergen and diet information is provided by the vendor.',
      });
    },
  );

  return router;
}
