import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { collection, getDocs, getDoc, setDoc, updateDoc, deleteDoc, doc, writeBatch, query, where, limit, getCountFromServer, serverTimestamp } from 'firebase/firestore'
import { ref, uploadBytes, getDownloadURL, deleteObject } from 'firebase/storage'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPencil, faTrash, faXmark, faCircleCheck, faCircleXmark, faArrowUp, faArrowDown, faTriangleExclamation, faIceCream, faJarWheat, faLayerGroup, faWandMagicSparkles, faCamera, faBoxesStacked, faClock } from '@fortawesome/free-solid-svg-icons'
import { faWhatsapp } from '@fortawesome/free-brands-svg-icons'
import { db, storage } from '../../firebase/config.jsx'
import { InlineLoader } from '../../components/Loader.jsx'
import ConfirmDialog from '../../components/ConfirmDialog.jsx'
import { resetCategoriesCache } from '../../hooks/useCatalog.js'
import { compressImage } from '../../utils/imageCompress.js'
import { DEFAULT_CATEGORIES, CATEGORY_NAME_MAX, CATEGORY_DESC_MAX, FLAVOR_LABEL_MAX, MIN_PER_FLAVOR_MAX, LEAD_TIME_MAX, slugify, validateCategory, toCategory, byCategoryOrder, categoryIcon } from '../../utils/categories.js'
import toast from 'react-hot-toast'

const EMPTY = {
  name: '', slug: '', visible: true, allowsFlavors: false, allowsExtras: false, boxMode: 'mix',
  description: '', imageUrl: '', imagePath: '',
  pricingMode: 'unit', flavorLabel: '', minPerFlavor: '', leadTimeDays: '', orderMode: 'cart', displayStyle: 'cards',
}
const intOrNull = v => (String(v).trim() === '' ? null : Number(v))

function removeImage(path) {
  if (path) deleteObject(ref(storage, path)).catch(err => console.warn('Old category image not deleted:', err?.code || err))
}
const BOX_MODE_LABEL = { mix: 'Mix — customer picks N pieces', single: 'Single — customer picks one' }

const badge = (on, color, bg) => ({
  display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, fontWeight: 700, borderRadius: 50, padding: '2px 9px',
  color: on ? color : 'var(--text-light)', background: on ? bg : 'var(--cream)', opacity: on ? 1 : 0.7,
})

// After any write: drop this browser's cached categories so the shop shows the change now.
const refreshStorefrontCache = resetCategoriesCache

export default function AdminCategories() {
  const navigate = useNavigate()
  const [cats,      setCats]      = useState([])
  const [counts,    setCounts]    = useState({})     // slug → product count
  const [loading,   setLoading]   = useState(true)
  const [loadError, setLoadError] = useState('')
  const [modal,     setModal]     = useState(false)
  const [editing,   setEditing]   = useState(null)   // category being edited (null = new)
  const [form,      setForm]      = useState(EMPTY)
  const [errors,    setErrors]    = useState({})
  const [saving,    setSaving]    = useState(false)
  const [image,     setImage]     = useState(null)   // new picture, already resized: { blob, preview }
  const [seeding,   setSeeding]   = useState(false)
  const [toDelete,  setToDelete]  = useState(null)   // { cat, count }

  async function load() {
    setLoading(true); setLoadError('')
    try {
      const snap = await getDocs(query(collection(db, 'categories'), limit(200)))
      const list = snap.docs.map(d => toCategory({ id: d.id, ...d.data() })).sort(byCategoryOrder)
      setCats(list)
      // Product count per category: server-side count() — about one read each
      const slugs = [...new Set([...list.map(c => c.slug), ...DEFAULT_CATEGORIES.map(c => c.slug)])]
      const results = await Promise.all(slugs.map(slug =>
        getCountFromServer(query(collection(db, 'products'), where('category', '==', slug)))
          .then(r => [slug, r.data().count]).catch(() => [slug, null])))
      setCounts(Object.fromEntries(results))
    } catch (err) {
      console.error('Categories load failed:', err)
      setLoadError(err?.code === 'permission-denied'
        ? 'Categories can’t be read yet — publish the new Firestore rules (categories block) first.'
        : 'Failed to load categories.')
    }
    setLoading(false)
  }

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load() }, [])

  function openNew() {
    setEditing(null); setForm(EMPTY); setImage(null); setErrors({}); setModal(true)
  }
  function openEdit(c) {
    setEditing(c)
    setForm({
      name: c.name, slug: c.slug, visible: c.visible, allowsFlavors: c.allowsFlavors, allowsExtras: c.allowsExtras, boxMode: c.boxMode,
      description: c.description, imageUrl: c.imageUrl, imagePath: c.imagePath,
      pricingMode: c.pricingMode, flavorLabel: c.flavorLabel === 'Flavor' ? '' : c.flavorLabel,
      minPerFlavor: c.minPerFlavor ?? '', leadTimeDays: c.leadTimeDays ?? '', orderMode: c.orderMode, displayStyle: c.displayStyle,
    })
    setImage(null); setErrors({}); setModal(true)
  }

  // Slug follows the name while creating; it can't change afterwards (products store it)
  function setName(e) {
    const name = e.target.value
    setForm(f => ({ ...f, name, slug: editing ? f.slug : slugify(name) }))
    setErrors(prev => ({ ...prev, name: '', slug: '' }))
  }

  const setField = k => e => {
    const { value } = e.target
    setForm(f => ({ ...f, [k]: value })); setErrors(prev => ({ ...prev, [k]: '' }))
  }

  async function handleImage(e) {
    const file = e.target.files[0]
    e.target.value = ''
    if (!file) return
    if (!file.type.startsWith('image/')) { toast.error('Please select an image file'); return }
    if (file.size > 25 * 1024 * 1024)    { toast.error('Image must be under 25MB'); return }
    try {
      const blob = await compressImage(file)
      setImage({ blob, preview: URL.createObjectURL(blob) })
    } catch { toast.error('This image couldn’t be read — please use a JPG or PNG') }
  }

  function clearImage() {
    setImage(null); setForm(f => ({ ...f, imageUrl: '', imagePath: '' }))
  }

  async function handleSave() {
    const data = {
      ...form, description: form.description.trim(), flavorLabel: form.flavorLabel.trim(),
      minPerFlavor: intOrNull(form.minPerFlavor), leadTimeDays: intOrNull(form.leadTimeDays),
      name: form.name.trim(), slug: (editing ? editing.slug : form.slug).trim(),
    }
    const errs = validateCategory(data)
    setErrors(errs)
    if (Object.keys(errs).length) return
    setSaving(true)
    let uploadedPath = ''
    try {
      const catRef = doc(db, 'categories', data.slug)
      if (!editing && (await getDoc(catRef)).exists()) { setErrors({ slug: 'A category with this slug already exists' }); setSaving(false); return }
      let { imageUrl, imagePath } = data
      if (image) {
        imagePath = `categories/${data.slug}_${Date.now()}.jpg`
        const fileRef = ref(storage, imagePath)
        // Every upload has its own name, so browsers may keep it for a year
        await uploadBytes(fileRef, image.blob, { contentType: 'image/jpeg', cacheControl: 'public, max-age=31536000' })
        uploadedPath = imagePath
        imageUrl = await getDownloadURL(fileRef)
      }
      const fields = {
        name: data.name, visible: data.visible, allowsFlavors: data.allowsFlavors, allowsExtras: data.allowsExtras, boxMode: data.boxMode,
        description: data.description, imageUrl, imagePath,
        pricingMode: data.pricingMode, flavorLabel: data.flavorLabel, minPerFlavor: data.minPerFlavor,
        leadTimeDays: data.leadTimeDays, orderMode: data.orderMode, displayStyle: data.displayStyle,
        updatedAt: serverTimestamp(),
      }
      if (editing) {
        await updateDoc(catRef, fields)
        if (editing.imagePath && editing.imagePath !== imagePath) removeImage(editing.imagePath)
        toast.success('Category updated')
      } else {
        const order = cats.reduce((m, c) => Math.max(m, c.order + 1), 0)
        await setDoc(catRef, { ...fields, slug: data.slug, order, createdAt: serverTimestamp() })
        toast.success('Category added')
      }
      refreshStorefrontCache()
      setModal(false); load()
    } catch (err) {
      console.error(err)
      removeImage(uploadedPath)   // the category wasn't saved, so don't leave the file behind
      toast.error(err.code === 'storage/unauthorized' ? 'Image upload was blocked — publish the new Storage rules first' : 'Failed to save: ' + (err.code || err.message))
    }
    setSaving(false)
  }

  async function createDefaults() {
    setSeeding(true)
    try {
      const batch = writeBatch(db)
      for (const c of DEFAULT_CATEGORIES) {
        batch.set(doc(db, 'categories', c.slug), { ...c, createdAt: serverTimestamp(), updatedAt: serverTimestamp() })
      }
      await batch.commit()
      refreshStorefrontCache()
      toast.success('Default categories created')
      load()
    } catch (err) { console.error(err); toast.error('Failed to create categories: ' + (err.code || err.message)) }
    setSeeding(false)
  }

  async function toggleVisible(c) {
    try {
      await updateDoc(doc(db, 'categories', c.slug), { visible: !c.visible, updatedAt: serverTimestamp() })
      refreshStorefrontCache()
      setCats(prev => prev.map(x => x.slug === c.slug ? { ...x, visible: !c.visible } : x))
      toast.success(c.visible ? `${c.name} hidden from customers` : `${c.name} visible to customers`)
    } catch (err) { console.error(err); toast.error('Failed to update') }
  }

  // Swap with the neighbour; the list is re-indexed 0..n-1, writing only changed docs
  async function move(c, dir) {
    const idx = cats.findIndex(x => x.slug === c.slug)
    const swap = idx + dir
    if (idx === -1 || swap < 0 || swap >= cats.length) return
    const next = [...cats]
    ;[next[idx], next[swap]] = [next[swap], next[idx]]
    const reindexed = next.map((x, i) => ({ ...x, order: i }))
    const prev = cats
    setCats(reindexed)
    try {
      const batch = writeBatch(db)
      let writes = 0
      for (const x of reindexed) {
        if (prev.find(o => o.slug === x.slug)?.order !== x.order) { batch.update(doc(db, 'categories', x.slug), { order: x.order }); writes++ }
      }
      if (writes) await batch.commit()
      refreshStorefrontCache()
    } catch (err) { console.error(err); toast.error('Failed to save the new order'); setCats(prev) }
  }

  // Re-count right before deleting: a category that still has products can't be deleted
  async function askDelete(c) {
    try {
      const r = await getCountFromServer(query(collection(db, 'products'), where('category', '==', c.slug)))
      setToDelete({ cat: c, count: r.data().count })
    } catch (err) { console.error(err); toast.error('Couldn’t check the category’s products') }
  }

  async function doDelete() {
    const { cat, count } = toDelete
    setToDelete(null)
    if (count > 0) { navigate('/admin/products'); return }   // blocked → go fix the products
    try {
      await deleteDoc(doc(db, 'categories', cat.slug))
      removeImage(cat.imagePath)
      refreshStorefrontCache()
      toast.success(`${cat.name} deleted`)
      load()
    } catch (err) { console.error(err); toast.error('Failed to delete') }
  }

  const blocked   = toDelete?.count > 0
  const picture   = image?.preview || form.imageUrl
  const hintStyle = { fontSize: 11, color: 'var(--text-light)', fontWeight: 400 }
  const fieldError = k => errors[k] && <div className="field-error"><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors[k]}</div>

  return (
    <>
      <ConfirmDialog
        open={!!toDelete}
        title={blocked ? 'Can’t delete this category' : 'Delete category'}
        message={toDelete && (blocked
          ? `“${toDelete.cat.name}” still has ${toDelete.count} product${toDelete.count === 1 ? '' : 's'} (including boxes and bites). Move them to another category or delete them first.`
          : `Delete “${toDelete.cat.name}”? It has no products. This cannot be undone.`)}
        confirmText={blocked ? 'Go to Products' : 'Delete'}
        cancelText={blocked ? 'Close' : 'Cancel'}
        danger={!blocked}
        icon={blocked ? <FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 48, color: '#E65100' }} /> : undefined}
        onConfirm={doDelete}
        onCancel={() => setToDelete(null)}
      />

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 12, flexWrap: 'wrap' }}>
        <h2 className="admin-page-title" style={{ marginBottom: 0 }}>Categories</h2>
        {/* Only once the defaults exist: a lone custom category would replace the built-in four */}
        {!loading && cats.length > 0 && <button className="btn btn-primary" onClick={openNew}>+ Add Category</button>}
      </div>
      <p style={{ fontSize: 13, color: 'var(--text-light)', marginBottom: 24, maxWidth: 720 }}>
        The shop tabs, home categories, product forms and box builder follow this list (top to bottom). Hiding a category hides it and all its products from customers.
      </p>

      {loading ? <InlineLoader text="Loading categories..." /> : loadError ? (
        <div className="alert alert-info" style={{ maxWidth: 720 }}>{loadError}</div>
      ) : cats.length === 0 ? (
        <div className="checkout-section" style={{ maxWidth: 720, textAlign: 'center' }}>
          <FontAwesomeIcon icon={faLayerGroup} style={{ fontSize: 40, color: 'var(--brown-light)', marginBottom: 12 }} />
          <h3 style={{ marginBottom: 8 }}>No categories yet</h3>
          <p style={{ fontSize: 14, color: 'var(--text-light)', marginBottom: 18 }}>
            The site is using the built-in four (Cookies, Brownies, Cheesecake, Tiramisu). Create them here to start managing categories — your products keep their categories.
          </p>
          <button className="btn btn-primary" onClick={createDefaults} disabled={seeding} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <FontAwesomeIcon icon={faWandMagicSparkles} /> {seeding ? 'Creating…' : 'Create default categories'}
          </button>
        </div>
      ) : (
        <div className="admin-table-wrapper">
          <table className="admin-table admin-table--stack">
            <thead>
              <tr><th>Order</th><th>Name</th><th>Products</th><th>Visible</th><th>Options</th><th>Box mode</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {cats.map((c, i) => (
                <tr key={c.slug} style={{ opacity: c.visible ? 1 : 0.75 }}>
                  <td data-label="Order">
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'center' }}>
                      <button className="btn-icon" onClick={() => move(c, -1)} disabled={i === 0} title="Move up" style={{ padding: 4, opacity: i === 0 ? 0.25 : 1 }}>
                        <FontAwesomeIcon icon={faArrowUp} style={{ fontSize: 13 }} />
                      </button>
                      <button className="btn-icon" onClick={() => move(c, 1)} disabled={i === cats.length - 1} title="Move down" style={{ padding: 4, opacity: i === cats.length - 1 ? 0.25 : 1 }}>
                        <FontAwesomeIcon icon={faArrowDown} style={{ fontSize: 13 }} />
                      </button>
                    </div>
                  </td>
                  <td data-label="Name">
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 600 }}>
                      {c.imageUrl
                        ? <img src={c.imageUrl} alt="" loading="lazy" style={{ width: 34, height: 34, borderRadius: 8, objectFit: 'cover' }} />
                        : <FontAwesomeIcon icon={categoryIcon(c.slug)} style={{ color: 'var(--brown-light)' }} />} {c.name}
                    </span>
                    <span style={{ display: 'block', fontSize: 11, color: 'var(--text-light)', fontFamily: 'monospace' }}>{c.slug}</span>
                  </td>
                  <td data-label="Products">{counts[c.slug] ?? '—'}</td>
                  <td data-label="Visible">
                    <button onClick={() => toggleVisible(c)} style={{ background: c.visible ? '#E8F5E9' : '#FFEBEE', color: c.visible ? '#2E7D32' : '#C62828', border: 'none', borderRadius: 50, padding: '5px 14px', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'Poppins,sans-serif', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                      <FontAwesomeIcon icon={c.visible ? faCircleCheck : faCircleXmark} style={{ fontSize: 12 }} /> {c.visible ? 'Visible' : 'Hidden'}
                    </button>
                  </td>
                  <td data-label="Options">
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <span style={badge(c.allowsFlavors, 'var(--brown)', 'var(--pink-light)')}><FontAwesomeIcon icon={faIceCream} style={{ fontSize: 10 }} /> Flavors{c.allowsFlavors ? '' : ' off'}</span>
                      <span style={badge(c.allowsExtras, '#2E7D32', '#E8F5E9')}><FontAwesomeIcon icon={faJarWheat} style={{ fontSize: 10 }} /> Extras{c.allowsExtras ? '' : ' off'}</span>
                      {c.pricingMode === 'packages' && <span style={badge(true, 'var(--brown)', 'var(--pink-light)')}><FontAwesomeIcon icon={faBoxesStacked} style={{ fontSize: 10 }} /> Packages</span>}
                      {c.leadTimeDays && <span style={badge(true, '#E65100', '#FFF3E0')}><FontAwesomeIcon icon={faClock} style={{ fontSize: 10 }} /> {c.leadTimeDays}d notice</span>}
                      {c.orderMode === 'whatsapp' && <span style={badge(true, '#2E7D32', '#E8F5E9')}><FontAwesomeIcon icon={faWhatsapp} style={{ fontSize: 11 }} /> WhatsApp</span>}
                    </div>
                  </td>
                  <td data-label="Box mode" style={{ fontSize: 13 }}>{c.pricingMode === 'packages' ? '—' : c.boxMode === 'mix' ? 'Mix (N pieces)' : 'Single'}</td>
                  <td className="stack-full">
                    <button className="btn-icon" onClick={() => openEdit(c)} title="Edit"><FontAwesomeIcon icon={faPencil} style={{ fontSize: 15 }} /></button>
                    <button className="btn-icon delete" onClick={() => askDelete(c)} title="Delete"><FontAwesomeIcon icon={faTrash} style={{ fontSize: 15 }} /></button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {modal && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setModal(false)}>
          <div className="modal" style={{ maxWidth: 540 }}>
            <button className="modal-close" onClick={() => setModal(false)}><FontAwesomeIcon icon={faXmark} style={{ fontSize: 18 }} /></button>
            <h3 style={{ marginBottom: 22 }}>{editing ? 'Edit Category' : 'New Category'}</h3>

            <div className="form-group">
              <label className="form-label">Name *</label>
              <input placeholder="e.g. Cupcakes" value={form.name} onChange={setName} maxLength={CATEGORY_NAME_MAX} className={errors.name ? 'error' : ''} />
              {errors.name && <div className="field-error"><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors.name}</div>}
            </div>

            <div className="form-group">
              <label className="form-label">Slug {editing ? <span style={{ fontSize: 11, color: 'var(--text-light)', fontWeight: 400 }}>— can’t be changed (saved on products)</span> : <span style={{ fontSize: 11, color: 'var(--text-light)', fontWeight: 400 }}>— made from the name; lowercase letters, numbers, dashes</span>}</label>
              <input
                value={form.slug}
                disabled={!!editing}
                onChange={e => { setForm(f => ({ ...f, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })); setErrors(prev => ({ ...prev, slug: '' })) }}
                maxLength={CATEGORY_NAME_MAX}
                className={errors.slug ? 'error' : ''}
                style={{ fontFamily: 'monospace', ...(editing ? { background: 'var(--cream)', color: 'var(--text-light)' } : {}) }}
              />
              {errors.slug && <div className="field-error"><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors.slug}</div>}
            </div>

            <div className="form-group">
              <label className="form-label">Description <span style={hintStyle}>— shown on the home page card</span></label>
              <textarea rows={2} maxLength={CATEGORY_DESC_MAX} value={form.description} onChange={setField('description')} placeholder="Leave empty for the default text" style={{ resize: 'vertical' }} />
              <div style={{ fontSize: 11, color: 'var(--text-light)', textAlign: 'right' }}>{form.description.length}/{CATEGORY_DESC_MAX}</div>
              {fieldError('description')}
            </div>

            <div className="form-group">
              <label className="form-label">Image <span style={hintStyle}>— made smaller automatically</span></label>
              <label className="upload-area-v2" style={{ display: 'block', cursor: 'pointer' }}>
                <input type="file" accept="image/*" onChange={handleImage} style={{ display: 'none' }} />
                {picture
                  ? <img src={picture} alt="Category preview" style={{ maxWidth: '100%', maxHeight: 180, borderRadius: 8 }} />
                  : <div className="upload-placeholder">
                      <div className="upload-icon"><FontAwesomeIcon icon={faCamera} style={{ fontSize: 34, color: 'var(--brown-light)' }} /></div>
                      <p className="upload-text">Click to upload image</p>
                    </div>}
              </label>
              {picture && (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, fontSize: 12, color: 'var(--text-light)' }}>
                  <span>Click the image to replace it</span>
                  <button type="button" onClick={clearImage} style={{ background: 'none', color: '#C62828', fontSize: 12, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                    <FontAwesomeIcon icon={faTrash} style={{ fontSize: 11 }} /> Remove image
                  </button>
                </div>
              )}
            </div>

            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Pricing</label>
                <select aria-label="Pricing" value={form.pricingMode} onChange={setField('pricingMode')}>
                  <option value="unit">Per item (normal)</option>
                  <option value="packages">Packages (10 cups, 20 cups…)</option>
                </select>
              </div>
              <div className="form-group">
                <label className="form-label">Ordering</label>
                <select aria-label="Ordering" value={form.orderMode} onChange={setField('orderMode')}>
                  <option value="cart">Cart and checkout</option>
                  <option value="whatsapp">WhatsApp (“DM to order”)</option>
                </select>
              </div>
            </div>
            <div className="form-row">
              <div className="form-group">
                <label className="form-label">Shop display</label>
                <select aria-label="Shop display" value={form.displayStyle} onChange={setField('displayStyle')}>
                  <option value="cards">Cards</option>
                  <option value="menu">Menu list</option>
                </select>
              </div>
              <div className="form-group">
                <label className="form-label">Notice needed (days)</label>
                <input aria-label="Notice needed" type="number" min={1} max={LEAD_TIME_MAX} step={1} placeholder="None" value={form.leadTimeDays} onChange={setField('leadTimeDays')} className={errors.leadTimeDays ? 'error' : ''} />
                {fieldError('leadTimeDays')}
              </div>
            </div>
            {form.allowsFlavors && (
              <div className="form-row">
                <div className="form-group">
                  <label className="form-label">Flavors are called</label>
                  <input aria-label="Flavors are called" placeholder="Flavor" maxLength={FLAVOR_LABEL_MAX} value={form.flavorLabel} onChange={setField('flavorLabel')} />
                  {fieldError('flavorLabel')}
                </div>
                {form.pricingMode === 'packages' && (
                  <div className="form-group">
                    <label className="form-label">Minimum per {(form.flavorLabel.trim() || 'Flavor').toLowerCase()}</label>
                    <input aria-label="Minimum per flavor" type="number" min={1} max={MIN_PER_FLAVOR_MAX} step={1} placeholder="None" value={form.minPerFlavor} onChange={setField('minPerFlavor')} className={errors.minPerFlavor ? 'error' : ''} />
                    {fieldError('minPerFlavor')}
                  </div>
                )}
              </div>
            )}
            {form.pricingMode === 'packages' && (
              <div className="alert alert-info" style={{ fontSize: 13, marginBottom: 18 }}>
                Each product here needs package rows (Products → Edit); until then it shows as unavailable. Extras, sale prices, boxes and bites aren’t used in package categories.
                {editing && editing.pricingMode !== 'packages' && counts[editing.slug] > 0 && <strong> This category already has {counts[editing.slug]} product{counts[editing.slug] === 1 ? '' : 's'}.</strong>}
              </div>
            )}

            {form.pricingMode === 'unit' && <div className="form-group">
              <label className="form-label">Box mode</label>
              <select aria-label="Box mode" value={form.boxMode} onChange={e => setForm(f => ({ ...f, boxMode: e.target.value }))}>
                <option value="mix">{BOX_MODE_LABEL.mix}</option>
                <option value="single">{BOX_MODE_LABEL.single}</option>
              </select>
              <div style={{ fontSize: 12, color: 'var(--text-light)', marginTop: 4 }}>How boxes in this category are filled. Mix: repeats allowed, you set the size per box.</div>
            </div>}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 24 }}>
              {[
                ['visible',       'Visible to customers', 'Hidden categories and their products don’t appear in the shop'],
                ['allowsFlavors', 'Allows flavors',       'Flavor picker on products; bites can be created in this category'],
                ['allowsExtras',  'Allows extras',        'Paid add-ons on products and bites'],
              ].map(([key, label, hint]) => (
                <label key={key} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', fontSize: 14 }}>
                  <input type="checkbox" checked={form[key]} onChange={e => setForm(f => ({ ...f, [key]: e.target.checked }))} style={{ width: 'auto', marginTop: 3 }} />
                  <span><strong>{label}</strong><span style={{ display: 'block', fontSize: 12, color: 'var(--text-light)' }}>{hint}</span></span>
                </label>
              ))}
            </div>

            <div style={{ display: 'flex', gap: 12 }}>
              <button className="btn btn-primary" onClick={handleSave} disabled={saving} style={{ flex: 1 }}>{saving ? 'Saving...' : editing ? 'Save Changes' : 'Add Category'}</button>
              <button className="btn btn-outline" onClick={() => setModal(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
