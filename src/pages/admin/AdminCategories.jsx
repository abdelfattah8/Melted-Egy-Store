import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { collection, getDocs, getDoc, setDoc, updateDoc, deleteDoc, doc, writeBatch, query, where, limit, getCountFromServer, serverTimestamp } from 'firebase/firestore'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPencil, faTrash, faXmark, faCircleCheck, faCircleXmark, faArrowUp, faArrowDown, faTriangleExclamation, faIceCream, faJarWheat, faLayerGroup, faWandMagicSparkles } from '@fortawesome/free-solid-svg-icons'
import { db } from '../../firebase/config.jsx'
import { InlineLoader } from '../../components/Loader.jsx'
import ConfirmDialog from '../../components/ConfirmDialog.jsx'
import { resetCategoriesCache } from '../../hooks/useCatalog.js'
import { DEFAULT_CATEGORIES, CATEGORY_NAME_MAX, slugify, validateCategory, toCategory, byCategoryOrder, categoryIcon } from '../../utils/categories.js'
import toast from 'react-hot-toast'

const EMPTY = { name: '', slug: '', visible: true, allowsFlavors: false, allowsExtras: false, boxMode: 'mix' }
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
    setEditing(null); setForm(EMPTY); setErrors({}); setModal(true)
  }
  function openEdit(c) {
    setEditing(c)
    setForm({ name: c.name, slug: c.slug, visible: c.visible, allowsFlavors: c.allowsFlavors, allowsExtras: c.allowsExtras, boxMode: c.boxMode })
    setErrors({}); setModal(true)
  }

  // Slug follows the name while creating; it can't change afterwards (products store it)
  function setName(e) {
    const name = e.target.value
    setForm(f => ({ ...f, name, slug: editing ? f.slug : slugify(name) }))
    setErrors(prev => ({ ...prev, name: '', slug: '' }))
  }

  async function handleSave() {
    const data = { ...form, name: form.name.trim(), slug: (editing ? editing.slug : form.slug).trim() }
    const errs = validateCategory(data)
    setErrors(errs)
    if (Object.keys(errs).length) return
    setSaving(true)
    try {
      const ref = doc(db, 'categories', data.slug)
      const fields = { name: data.name, visible: data.visible, allowsFlavors: data.allowsFlavors, allowsExtras: data.allowsExtras, boxMode: data.boxMode, updatedAt: serverTimestamp() }
      if (editing) {
        await updateDoc(ref, fields)
        toast.success('Category updated')
      } else {
        if ((await getDoc(ref)).exists()) { setErrors({ slug: 'A category with this slug already exists' }); setSaving(false); return }
        const order = cats.reduce((m, c) => Math.max(m, c.order + 1), 0)
        await setDoc(ref, { ...fields, slug: data.slug, order, createdAt: serverTimestamp() })
        toast.success('Category added')
      }
      refreshStorefrontCache()
      setModal(false); load()
    } catch (err) { console.error(err); toast.error('Failed to save: ' + (err.code || err.message)) }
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
      refreshStorefrontCache()
      toast.success(`${cat.name} deleted`)
      load()
    } catch (err) { console.error(err); toast.error('Failed to delete') }
  }

  const blocked = toDelete?.count > 0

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
                      <FontAwesomeIcon icon={categoryIcon(c.slug)} style={{ color: 'var(--brown-light)' }} /> {c.name}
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
                    </div>
                  </td>
                  <td data-label="Box mode" style={{ fontSize: 13 }}>{c.boxMode === 'mix' ? 'Mix (N pieces)' : 'Single'}</td>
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
          <div className="modal" style={{ maxWidth: 480 }}>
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
              <label className="form-label">Box mode</label>
              <select value={form.boxMode} onChange={e => setForm(f => ({ ...f, boxMode: e.target.value }))}>
                <option value="mix">{BOX_MODE_LABEL.mix}</option>
                <option value="single">{BOX_MODE_LABEL.single}</option>
              </select>
              <div style={{ fontSize: 12, color: 'var(--text-light)', marginTop: 4 }}>How boxes in this category are filled. Mix: repeats allowed, you set the size per box.</div>
            </div>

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
