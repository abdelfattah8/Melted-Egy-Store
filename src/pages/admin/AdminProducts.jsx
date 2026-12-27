import { useEffect, useState } from 'react'
import { collection, getDocs, addDoc, updateDoc, deleteDoc, doc, writeBatch, query, limit } from 'firebase/firestore'
import { ref, uploadBytesResumable, getDownloadURL, deleteObject } from 'firebase/storage'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faPencil, faTag, faTrash, faCamera, faCircleCheck, faCircleXmark, faWandMagicSparkles, faTriangleExclamation, faXmark, faCookieBite, faBoxOpen, faIceCream, faJarWheat, faArrowUp, faArrowDown } from '@fortawesome/free-solid-svg-icons'
import { db, storage } from '../../firebase/config.jsx'
import { byDisplayOrder } from '../../utils/displayOrder.js'
import { InlineLoader } from '../../components/Loader.jsx'
import ConfirmDialog from '../../components/ConfirmDialog.jsx'
import { DEFAULT_CATEGORIES, toCategory, byCategoryOrder, categoryMap, categoryIcon, categoryLabel, hasAllowedItems } from '../../utils/categories.js'
import { flavorLabelOf, lowestPackagePrice, packagesOf } from '../../utils/packages.js'
import toast from 'react-hot-toast'

const EMPTY      = { name: '', description: '', price: '', category: 'cookies', available: true, imageUrl: '', onSale: false, salePrice: '', isNew: false, stock: '', flavorIds: [], extraIds: [], packages: [] }
const BOX_EMPTY  = { name: '', description: '', price: '', boxCategory: 'cookies', boxSize: '', allowedProductIds: [], stock: '', available: true, imageUrl: '', onSale: false, salePrice: '', isNew: false }
const BITE_EMPTY = { name: '', description: '', price: '', biteCategory: 'cookies', pieceCount: '', contents: [], stock: '', available: true, imageUrl: '', onSale: false, salePrice: '', isNew: false, extraIds: [] }

// Plain products of a category — the items a box of that category can contain
const plainOf = (products, cat) => products.filter(p => !p.type && p.category === cat)

// Package rows ("10 cups", 10 pieces, 950 EGP) of products in a "packages" category
const newPackageRow  = () => ({ id: Math.random().toString(36).slice(2, 10), label: '', quantity: '', price: '' })
const packageRowsFor = p => (packagesOf(p).length ? packagesOf(p).map(r => ({ ...r })) : [newPackageRow()])

function validatePackages(form) {
  const errs = validate({ ...form, price: 1, onSale: false })   // name + stock
  const bad  = (form.packages || []).some(r =>
    !r.label.trim() || !Number.isInteger(Number(r.quantity)) || Number(r.quantity) < 1 || Number(r.quantity) > 1000 || !(Number(r.price) > 0))
  if (!form.packages?.length) errs.packages = 'Add at least one package'
  else if (bad)               errs.packages = 'Every package needs a name, a whole number of pieces (1–1000) and a price'
  return errs
}

// Unique storage path for a product image upload
const imagePath = file => `products/${Date.now()}_${file.name.replace(/\s/g, '_')}`


function validate(form) {
  const errs = {}
  if (!form.name.trim())              errs.name      = 'Product name is required'
  if (!form.price || form.price <= 0) errs.price     = 'Enter a valid price'
  if (form.onSale) {
    if (!form.salePrice || Number(form.salePrice) <= 0)       errs.salePrice = 'Enter a valid sale price'
    if (Number(form.salePrice) >= Number(form.price))         errs.salePrice = 'Sale price must be less than original price'
  }
  if (form.stock !== '' && (isNaN(Number(form.stock)) || Number(form.stock) < 0 || !Number.isInteger(Number(form.stock)))) {
    errs.stock = 'Stock must be a whole number (0 or more)'
  }
  return errs
}

function validateBite(form) {
  const errs = {}
  if (!form.name.trim())                      errs.name  = 'Bite name is required'
  if (!form.price || Number(form.price) <= 0) errs.price = 'Enter a valid price'
  if (form.onSale) {
    if (!form.salePrice || Number(form.salePrice) <= 0)       errs.salePrice = 'Enter a valid sale price'
    if (Number(form.salePrice) >= Number(form.price))         errs.salePrice = 'Sale price must be less than original price'
  }
  const n = Number(form.pieceCount)
  if (!form.pieceCount || !Number.isInteger(n) || n < 1) errs.pieceCount = 'Enter a valid piece count (1 or more)'
  if (form.stock !== '' && (isNaN(Number(form.stock)) || Number(form.stock) < 0 || !Number.isInteger(Number(form.stock)))) {
    errs.stock = 'Stock must be a whole number (0 or more)'
  }
  return errs
}

function validateBox(form, mode) {
  const errs = {}
  if (!form.name.trim())              errs.name  = 'Box name is required'
  if (!form.price || Number(form.price) <= 0) errs.price = 'Enter a valid price'
  if (form.onSale) {
    if (!form.salePrice || Number(form.salePrice) <= 0)       errs.salePrice = 'Enter a valid sale price'
    if (Number(form.salePrice) >= Number(form.price))         errs.salePrice = 'Sale price must be less than original price'
  }
  if (mode === 'mix') {
    const n = Number(form.boxSize)
    if (!form.boxSize || !Number.isInteger(n) || n < 1) errs.boxSize = 'Enter a valid piece count (e.g. 6)'
  }
  if (!(form.allowedProductIds || []).length) errs.allowedProductIds = 'Tick at least one item the customer can put in this box'
  if (form.stock !== '' && (isNaN(Number(form.stock)) || Number(form.stock) < 0 || !Number.isInteger(Number(form.stock)))) {
    errs.stock = 'Stock must be a whole number (0 or more)'
  }
  return errs
}

export default function AdminProducts() {
  const [products, setProducts] = useState([])
  const [loading,  setLoading]  = useState(true)
  const [modal,    setModal]    = useState(false)
  const [formType, setFormType] = useState('product') // 'product' | 'box'
  const [editing,  setEditing]  = useState(null)
  const [form,     setForm]     = useState(EMPTY)
  const [errors,   setErrors]   = useState({})
  const [imgFile,  setImgFile]  = useState(null)
  const [imgPreview, setImgPreview]             = useState('')
  const [uploadProgress, setUploadProgress]     = useState(0)
  const [saving,         setSaving]             = useState(false)
  const [confirmDelete,  setConfirmDelete]       = useState(null)
  const [allFlavors,     setAllFlavors]          = useState([])
  const [allExtras,      setAllExtras]           = useState([])
  const [categories,     setCategories]          = useState(DEFAULT_CATEGORIES)

  async function load() {
    setLoading(true)
    try {
      const snap = await getDocs(query(collection(db, 'products'), limit(500)))
      // Same ordering the shop shows — the table IS the display order
      setProducts(snap.docs.map(d => ({ id: d.id, ...d.data() })).sort(byDisplayOrder))
    } catch (err) { console.error('Products load failed:', err); toast.error('Failed to load products') }
    setLoading(false)
  }

  // Flavors/extras feed the checkbox pickers in the product form
  async function loadCatalog() {
    try {
      const [fSnap, eSnap] = await Promise.all([
        getDocs(query(collection(db, 'flavors'), limit(500))),
        getDocs(query(collection(db, 'extras'), limit(500))),
      ])
      const byName = (a, b) => (a.name || '').localeCompare(b.name || '')
      setAllFlavors(fSnap.docs.map(d => ({ id: d.id, ...d.data() })).sort(byName))
      setAllExtras(eSnap.docs.map(d => ({ id: d.id, ...d.data() })).sort(byName))
    } catch (err) { console.error('Flavors/extras load failed:', err) }
    // Categories are read fresh here (not from the 10-minute cache); until the
    // collection has docs the original four are used.
    try {
      const cSnap = await getDocs(query(collection(db, 'categories'), limit(200)))
      if (!cSnap.empty) setCategories(cSnap.docs.map(d => toCategory({ id: d.id, ...d.data() })).sort(byCategoryOrder))
    } catch (err) { console.warn('Categories load failed — using the default categories:', err?.code || err) }
  }

  const catMap      = categoryMap(categories)
  const catOf       = slug => catMap[slug] || { slug, name: categoryLabel(slug, catMap), allowsFlavors: true, allowsExtras: true, boxMode: 'mix' }
  const firstSlug   = categories[0]?.slug || 'cookies'
  // Boxes and bites are sold per item, so package categories aren't offered for them
  const boxCats     = categories.filter(c => c.pricingMode !== 'packages')
  const biteCats    = boxCats.filter(c => c.allowsFlavors)
  // Dropdown options: every category in admin order (+ the item's current one if it's unknown)
  const catOptions  = current => [...categories, ...(current && !catMap[current] ? [catOf(current)] : [])]
  const optionLabel = c => `${c.name}${c.visible === false ? ' (hidden)' : ''}`

  // Box form from a box doc. Boxes saved before allowedProductIds existed allowed every
  // plain product of their category — pre-tick all of them so saving keeps that result.
  function boxFormFrom(p, overrides = {}) {
    const cat = p.boxCategory || p.category
    // Items since deleted or moved to another category are dropped.
    const allowed = plainOf(products, cat).map(x => x.id).filter(id => !hasAllowedItems(p) || p.allowedProductIds.includes(id))
    return { name: p.name, description: p.description || '', price: p.price, boxCategory: cat, boxSize: p.boxSize ?? '', allowedProductIds: allowed, stock: p.stock ?? '', available: p.available, imageUrl: p.imageUrl || '', onSale: p.onSale || false, salePrice: p.salePrice || '', isNew: p.isNew || false, ...overrides }
  }

  function setBoxCategory(e) {
    const cat = e.target.value
    // Allowed items belong to one category — switching starts the list over
    setForm(f => ({ ...f, boxCategory: cat, allowedProductIds: [] }))
    setErrors(prev => ({ ...prev, allowedProductIds: '', boxSize: '' }))
  }

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(); loadCatalog() }, [])

  function openNewProduct() {
    setFormType('product'); setEditing(null); setForm({ ...EMPTY, category: firstSlug, packages: [newPackageRow()] })
    setImgFile(null); setImgPreview(''); setErrors({}); setUploadProgress(0); setModal(true)
  }

  function openNewBox() {
    setFormType('box'); setEditing(null); setForm({ ...BOX_EMPTY, boxCategory: boxCats[0]?.slug || firstSlug })
    setImgFile(null); setImgPreview(''); setErrors({}); setUploadProgress(0); setModal(true)
  }

  function openNewBite() {
    setFormType('bite'); setEditing(null); setForm({ ...BITE_EMPTY, biteCategory: biteCats[0]?.slug || firstSlug })
    setImgFile(null); setImgPreview(''); setErrors({}); setUploadProgress(0); setModal(true)
  }

  function biteFormFrom(p, overrides = {}) {
    return { name: p.name, description: p.description || '', price: p.price, biteCategory: p.category || 'cookies', pieceCount: p.pieceCount ?? '', contents: p.contents || [], stock: p.stock ?? '', available: p.available, imageUrl: p.imageUrl || '', onSale: p.onSale || false, salePrice: p.salePrice || '', isNew: p.isNew || false, extraIds: p.extraIds || [], ...overrides }
  }

  // Switching the bite category prunes contents that no longer match it
  function setBiteCategory(e) {
    const cat = e.target.value
    setForm(f => ({
      ...f,
      biteCategory: cat,
      contents: (f.contents || []).filter(c => products.find(p => p.id === c.id)?.category === cat),
    }))
  }

  function openEdit(p) {
    setEditing(p)
    if (p.type === 'box') {
      setFormType('box')
      setForm(boxFormFrom(p))
    } else if (p.type === 'bite') {
      setFormType('bite')
      setForm(biteFormFrom(p))
    } else {
      setFormType('product')
      setForm({ name: p.name, description: p.description || '', price: p.price, category: p.category, available: p.available, imageUrl: p.imageUrl || '', onSale: p.onSale || false, salePrice: p.salePrice || '', isNew: p.isNew || false, stock: p.stock ?? '', flavorIds: p.flavorIds || [], extraIds: p.extraIds || [], packages: packageRowsFor(p) })
    }
    setImgFile(null); setImgPreview(p.imageUrl || ''); setErrors({}); setUploadProgress(0); setModal(true)
  }

  function handleImg(e) {
    const file = e.target.files[0]
    if (!file) return
    if (!file.type.startsWith('image/')) { toast.error('Please select an image file'); return }
    if (file.size > 5 * 1024 * 1024)    { toast.error('Image must be under 5MB'); return }
    setImgFile(file); setImgPreview(URL.createObjectURL(file))
  }

  function uploadImage(file, path) {
    return new Promise((resolve, reject) => {
      const storageRef = ref(storage, path)
      const task = uploadBytesResumable(storageRef, file)
      task.on('state_changed',
        snap => setUploadProgress(Math.round(snap.bytesTransferred / snap.totalBytes * 100)),
        err  => reject(err),
        async () => resolve(await getDownloadURL(task.snapshot.ref))
      )
    })
  }

  async function handleSave() {
    const errs = formType === 'box' ? validateBox(form, catOf(form.boxCategory).boxMode) : formType === 'bite' ? validateBite(form) : byPackage ? validatePackages(form) : validate(form)
    setErrors(errs)
    if (Object.keys(errs).length) return
    setSaving(true)
    try {
      let imageUrl = form.imageUrl
      if (imgFile) {
        toast.loading('Uploading image...', { id: 'upload' })
        imageUrl = await uploadImage(imgFile, imagePath(imgFile))
        toast.dismiss('upload')
      }

      let data
      if (formType === 'bite') {
        data = {
          type: 'bite',
          name: form.name.trim(),
          description: form.description.trim(),
          price: Number(form.price),
          category: form.biteCategory,
          pieceCount: Number(form.pieceCount),
          contents: form.contents || [],
          available: form.available,
          imageUrl: imageUrl || '',
          onSale: form.onSale,
          salePrice: form.onSale ? Number(form.salePrice) : null,
          isNew: form.isNew,
          stock: form.stock !== '' ? Number(form.stock) : null,
          // No admin-assigned flavors — the customer picks ONE flavor at purchase.
          // Extras only when the category allows them.
          extraIds: catOf(form.biteCategory).allowsExtras ? (form.extraIds || []) : [],
          updatedAt: new Date(),
        }
      } else if (formType === 'box') {
        data = {
          type: 'box',
          name: form.name.trim(),
          description: form.description.trim(),
          price: Number(form.price),
          category: form.boxCategory,
          boxCategory: form.boxCategory,
          // 'mix': customer fills boxSize pieces; 'single': picks exactly one item
          boxMode: catOf(form.boxCategory).boxMode,
          boxSize: catOf(form.boxCategory).boxMode === 'mix' ? Number(form.boxSize) : null,
          // The items the customer may choose from (checked again at checkout)
          allowedProductIds: form.allowedProductIds,
          available: form.available,
          imageUrl: imageUrl || '',
          onSale: form.onSale,
          salePrice: form.onSale ? Number(form.salePrice) : null,
          isNew: form.isNew,
          stock: form.stock !== '' ? Number(form.stock) : null,
          updatedAt: new Date(),
        }
      } else {
        data = {
          name: form.name.trim(), description: form.description.trim(), price: Number(form.price),
          category: form.category, available: form.available, imageUrl: imageUrl || '',
          onSale: form.onSale, salePrice: form.onSale ? Number(form.salePrice) : null,
          isNew: form.isNew, stock: form.stock !== '' ? Number(form.stock) : null,
          // Flavors / extras only when the category allows them
          flavorIds: catOf(form.category).allowsFlavors ? (form.flavorIds || []) : [],
          extraIds:  catOf(form.category).allowsExtras  ? (form.extraIds  || []) : [],
          updatedAt: new Date(),
        }
        if (byPackage) {
          const packages = form.packages.map(r => ({ id: r.id, label: r.label.trim(), quantity: Number(r.quantity), price: Number(r.price) }))
          // `price` = the cheapest package: used for sorting and "From … EGP"
          Object.assign(data, { packages, price: lowestPackagePrice(packages), onSale: false, salePrice: null, extraIds: [] })
        } else if (packagesOf(editing).length) data.packages = []   // moved to a per-item category
      }

      const typeLabel = formType === 'box' ? 'Box' : formType === 'bite' ? 'Bite' : 'Product'
      if (editing) {
        await updateDoc(doc(db, 'products', editing.id), data)
        toast.success(`${typeLabel} updated!`)
      } else {
        await addDoc(collection(db, 'products'), { ...data, createdAt: new Date(), sortOrder: nextSortOrder() })
        toast.success(`${typeLabel} added!`)
      }
      setModal(false); load()
    } catch (err) {
      if (err.code === 'storage/unauthorized') toast.error('Storage permission denied — check Firebase Storage rules')
      else toast.error('Something went wrong: ' + err.message)
    }
    setSaving(false); setUploadProgress(0)
  }

  // New items land at the END of the display order
  const nextSortOrder = () =>
    products.reduce((m, p) => typeof p.sortOrder === 'number' && p.sortOrder >= m ? p.sortOrder + 1 : m, 0)

  /**
   * Move a row up (-1) or down (+1) and persist the new display order.
   * The whole list is re-indexed 0..n-1 but only docs whose sortOrder actually
   * changed are written — one batch normalises everything on the first move,
   * after that a move costs just 2 writes.
   */
  async function move(p, dir) {
    const idx  = products.findIndex(x => x.id === p.id)
    const swap = idx + dir
    if (idx === -1 || swap < 0 || swap >= products.length) return
    const next = [...products]
    ;[next[idx], next[swap]] = [next[swap], next[idx]]
    const reindexed = next.map((x, i) => ({ ...x, sortOrder: i }))
    const prevState = products
    setProducts(reindexed) // optimistic — arrows stay responsive
    try {
      const batch = writeBatch(db)
      let writes = 0
      for (const x of reindexed) {
        if (prevState.find(o => o.id === x.id)?.sortOrder !== x.sortOrder) {
          batch.update(doc(db, 'products', x.id), { sortOrder: x.sortOrder })
          writes++
        }
      }
      if (writes) await batch.commit()
    } catch (err) {
      console.error('Reorder failed:', err)
      toast.error('Failed to save the new order')
      setProducts(prevState)
    }
  }

  function handleDelete(p) { setConfirmDelete(p) }

  async function doDelete() {
    const p = confirmDelete
    setConfirmDelete(null)
    try {
      await deleteDoc(doc(db, 'products', p.id))
      if (p.imageUrl) { try { await deleteObject(ref(storage, p.imageUrl)) } catch (e) { console.warn('Image delete failed:', e) } }
      toast.success('Deleted')
      load()
    } catch { toast.error('Failed to delete') }
  }

  async function toggleAvailability(p) {
    await updateDoc(doc(db, 'products', p.id), { available: !p.available })
    load()
  }

  async function toggleSale(p) {
    if (p.onSale) {
      await updateDoc(doc(db, 'products', p.id), { onSale: false, salePrice: null })
      toast.success('Sale removed'); load()
    } else {
      setEditing(p)
      if (p.type === 'box') {
        setFormType('box')
        setForm(boxFormFrom(p, { onSale: true, salePrice: '' }))
      } else if (p.type === 'bite') {
        setFormType('bite')
        setForm(biteFormFrom(p, { onSale: true, salePrice: '' }))
      } else {
        setFormType('product')
        setForm({ name: p.name, description: p.description || '', price: p.price, category: p.category, available: p.available, imageUrl: p.imageUrl || '', onSale: true, salePrice: '', isNew: p.isNew || false, stock: p.stock ?? '', flavorIds: p.flavorIds || [], extraIds: p.extraIds || [], packages: packageRowsFor(p) })
      }
      setImgFile(null); setImgPreview(p.imageUrl || ''); setErrors({}); setUploadProgress(0); setModal(true)
      toast('Set the sale price and save', { icon: <FontAwesomeIcon icon={faTag} style={{ fontSize: 16 }} /> })
    }
  }

  const set = k => e => { setForm({ ...form, [k]: e.target.value }); setErrors(prev => ({ ...prev, [k]: '' })) }
  const toggleId = (k, id) => setForm(f => {
    const list = f[k] || []
    return { ...f, [k]: list.includes(id) ? list.filter(x => x !== id) : [...list, id] }
  })
  const discountPct = (p) => p.onSale && p.salePrice ? Math.round((1 - p.salePrice / p.price) * 100) : 0

  const isBoxCounting = catOf(form.boxCategory).boxMode === 'mix'
  // Which category's rules apply to the open form (flavors / extras pickers)
  const formCat   = catOf(formType === 'bite' ? form.biteCategory : form.category)
  const byPackage = formType === 'product' && formCat.pricingMode === 'packages'
  const soldByPackage = p => !p.type && catMap[p.category]?.pricingMode === 'packages'
  const setPackages = fn => { setForm(f => ({ ...f, packages: fn(f.packages || []) })); setErrors(prev => ({ ...prev, packages: '' })) }
  const setPackage  = (i, k) => e => { const { value } = e.target; setPackages(rows => rows.map((r, j) => j === i ? { ...r, [k]: value } : r)) }
  const movePackage = (i, dir) => setPackages(rows => { const next = [...rows]; [next[i], next[i + dir]] = [next[i + dir], next[i]]; return next })

  return (
    <>
      <ConfirmDialog
        open={!!confirmDelete}
        title="Delete"
        message={`Delete "${confirmDelete?.name}"? This cannot be undone.`}
        confirmText="Delete"
        danger
        onConfirm={doDelete}
        onCancel={() => setConfirmDelete(null)}
      />

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 32 }}>
        <h2 className="admin-page-title" style={{ marginBottom: 0 }}>Products</h2>
        <div style={{ display: 'flex', gap: 10 }}>
          <button className="btn btn-outline btn-sm" onClick={openNewBite} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <FontAwesomeIcon icon={faCookieBite} style={{ fontSize: 14 }} /> Add Bite
          </button>
          <button className="btn btn-outline btn-sm" onClick={openNewBox} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <FontAwesomeIcon icon={faBoxOpen} style={{ fontSize: 14 }} /> Add Box
          </button>
          <button className="btn btn-primary" onClick={openNewProduct}>+ Add Product</button>
        </div>
      </div>

      {loading ? <InlineLoader text="Loading products..." /> : (
        <div className="admin-table-wrapper">
          <table className="admin-table admin-table--stack">
            <thead>
              <tr><th>Order</th><th>Image</th><th>Name</th><th>Category</th><th>Price</th><th>Sale</th><th>Stock</th><th>Status</th><th>Actions</th></tr>
            </thead>
            <tbody>
              {products.length === 0 && (
                <tr><td colSpan={9} style={{ textAlign: 'center', padding: 48, color: 'var(--text-light)' }}>No products yet. Add your first one!</td></tr>
              )}
              {products.map((p, i) => {
                const catIcon  = categoryIcon(p.category)
                const isBox    = p.type === 'box'
                const isBite   = p.type === 'bite'
                return (
                  <tr key={p.id} style={{ background: p.onSale ? '#FFF8E7' : '' }}>
                    <td data-label="Order">
                      {/* Display-order controls — the table order is the shop order */}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'center' }}>
                        <button
                          className="btn-icon"
                          onClick={() => move(p, -1)}
                          disabled={i === 0}
                          title="Move up"
                          style={{ padding: 4, opacity: i === 0 ? 0.25 : 1, cursor: i === 0 ? 'default' : 'pointer' }}
                        >
                          <FontAwesomeIcon icon={faArrowUp} style={{ fontSize: 13 }} />
                        </button>
                        <button
                          className="btn-icon"
                          onClick={() => move(p, 1)}
                          disabled={i === products.length - 1}
                          title="Move down"
                          style={{ padding: 4, opacity: i === products.length - 1 ? 0.25 : 1, cursor: i === products.length - 1 ? 'default' : 'pointer' }}
                        >
                          <FontAwesomeIcon icon={faArrowDown} style={{ fontSize: 13 }} />
                        </button>
                      </div>
                    </td>
                    <td data-label="Image">
                      {p.imageUrl
                        ? <img src={p.imageUrl} alt={p.name} className="admin-product-img" loading="lazy" />
                        : <div className="admin-product-img-placeholder" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                            <FontAwesomeIcon icon={isBox ? faBoxOpen : catIcon} style={{ fontSize: 24, color: 'var(--brown-light)' }} />
                          </div>
                      }
                    </td>
                    <td data-label="Name" style={{ fontWeight: 600 }}>
                      {isBox && (
                        <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--brown)', background: 'var(--pink-light)', borderRadius: 4, padding: '1px 7px', marginLeft: 6, verticalAlign: 'middle' }}>BOX</span>
                      )}
                      {isBite && (
                        <span style={{ fontSize: 10, fontWeight: 700, color: 'white', background: 'var(--brown)', borderRadius: 4, padding: '1px 7px', marginLeft: 6, verticalAlign: 'middle' }}>BITE</span>
                      )}
                      {p.name}
                    </td>
                    <td data-label="Category">
                      {categoryLabel(p.category, catMap)}
                      {catMap[p.category]?.visible === false && <span style={{ fontSize: 11, color: '#C62828', display: 'block' }}>category hidden</span>}
                      {isBox && p.boxSize && <span style={{ fontSize: 11, color: 'var(--text-light)', display: 'block' }}>{p.boxSize} pcs</span>}
                      {isBite && p.pieceCount && <span style={{ fontSize: 11, color: 'var(--text-light)', display: 'block' }}>{p.pieceCount} pcs</span>}
                    </td>
                    <td data-label="Price">
                      {soldByPackage(p) ? (
                        packagesOf(p).length
                          ? packagesOf(p).map(r => <span key={r.id} style={{ display: 'block', fontSize: 12, whiteSpace: 'nowrap' }}>{r.label}: <strong style={{ color: 'var(--brown)' }}>{r.price} EGP</strong></span>)
                          : <span style={{ fontSize: 12, fontWeight: 600, color: '#C62828' }}>Needs packages</span>
                      ) : p.onSale && p.salePrice ? (
                        <div>
                          <span style={{ textDecoration: 'line-through', color: 'var(--text-light)', fontSize: 13 }}>{p.price} EGP</span>
                          <span style={{ color: '#e53935', fontWeight: 700, display: 'block' }}>{p.salePrice} EGP</span>
                        </div>
                      ) : (
                        <span style={{ fontWeight: 700, color: 'var(--brown)' }}>{p.price} EGP</span>
                      )}
                    </td>
                    <td data-label="Sale">
                      {p.onSale && p.salePrice ? (
                        <span style={{ display: 'inline-block', background: '#e53935', color: 'white', fontSize: 11, fontWeight: 700, lineHeight: 1.4, padding: '3px 11px', borderRadius: 50, whiteSpace: 'nowrap', verticalAlign: 'middle' }}>-{discountPct(p)}% OFF</span>
                      ) : (
                        <span style={{ color: 'var(--text-light)', fontSize: 12 }}>—</span>
                      )}
                    </td>
                    <td data-label="Stock">
                      {p.stock == null
                        ? <span style={{ color: 'var(--text-light)', fontSize: 12 }}>—</span>
                        : <span style={{ fontWeight: 600, color: p.stock === 0 ? '#e53935' : 'var(--brown-dark)' }}>{p.stock}</span>
                      }
                    </td>
                    <td data-label="Status">
                      <button onClick={() => toggleAvailability(p)} style={{ background: p.available ? '#E8F5E9' : '#FFEBEE', color: p.available ? '#2E7D32' : '#C62828', border: 'none', borderRadius: 50, padding: '5px 14px', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'Poppins,sans-serif', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                        {p.available
                          ? <><FontAwesomeIcon icon={faCircleCheck} style={{ fontSize: 12 }} /> Visible</>
                          : <><FontAwesomeIcon icon={faCircleXmark} style={{ fontSize: 12 }} /> Hidden</>}
                      </button>
                    </td>
                    <td className="stack-full">
                      <button className="btn-icon" onClick={() => openEdit(p)} title="Edit"><FontAwesomeIcon icon={faPencil} style={{ fontSize: 15 }} /></button>
                      {!soldByPackage(p) && <button className="btn-icon" onClick={() => toggleSale(p)} title={p.onSale ? 'Remove Sale' : 'Add Sale'} style={{ background: p.onSale ? '#FFF3E0' : '' }}>
                        <FontAwesomeIcon icon={faTag} style={{ fontSize: 15 }} />
                      </button>}
                      <button className="btn-icon delete" onClick={() => handleDelete(p)} title="Delete"><FontAwesomeIcon icon={faTrash} style={{ fontSize: 15 }} /></button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* ── MODAL ── */}
      {modal && (
        <div className="modal-overlay" onClick={e => e.target === e.currentTarget && setModal(false)}>
          <div className="modal">
            <button className="modal-close" onClick={() => setModal(false)}><FontAwesomeIcon icon={faXmark} style={{ fontSize: 18 }} /></button>

            {/* Title */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 24 }}>
              <FontAwesomeIcon icon={formType === 'box' ? faBoxOpen : faCookieBite} style={{ fontSize: 20, color: 'var(--brown)' }} />
              <h3 style={{ margin: 0 }}>
                {formType === 'box'
                  ? (editing ? 'Edit Box' : 'Add New Box')
                  : formType === 'bite'
                    ? (editing ? 'Edit Bite' : 'Add New Bite')
                    : (editing ? 'Edit Product' : 'Add New Product')}
              </h3>
            </div>

            {/* Shared: Name */}
            <div className="form-group">
              <label className="form-label">{formType === 'box' ? 'Box Name' : formType === 'bite' ? 'Bite Name' : 'Product Name'} *</label>
              <input
                placeholder={formType === 'box' ? 'e.g. Cookie Assortment Box' : formType === 'bite' ? 'e.g. Mini Cookie Bites' : 'e.g. Nutella Stuffed Cookies'}
                value={form.name} onChange={set('name')} className={errors.name ? 'error' : ''}
              />
              {errors.name && <div className="field-error"><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors.name}</div>}
            </div>

            {/* Shared: Description */}
            <div className="form-group">
              <label className="form-label">Description</label>
              <textarea placeholder="Describe the product..." value={form.description} onChange={set('description')} rows={3} style={{ resize: 'vertical' }} />
            </div>

            {/* Price row — differs by type */}
            {formType === 'box' ? (
              <>
                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">Box Price (EGP) *</label>
                    <input type="number" placeholder="250" value={form.price} onChange={set('price')} min={1} className={errors.price ? 'error' : ''} />
                    {errors.price && <div className="field-error"><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors.price}</div>}
                  </div>
                  <div className="form-group">
                    <label className="form-label">Box Category *</label>
                    <select value={form.boxCategory} onChange={setBoxCategory}>
                      {catOptions(form.boxCategory).filter(c => c.slug === form.boxCategory || c.pricingMode !== 'packages').map(c => <option key={c.slug} value={c.slug}>{optionLabel(c)}</option>)}
                    </select>
                  </div>
                </div>

                {/* Box size — only for counting categories */}
                {isBoxCounting && (
                  <div className="form-group">
                    <label className="form-label">Box Size (pieces) *</label>
                    <input type="number" placeholder="e.g. 6" value={form.boxSize} onChange={set('boxSize')} min={1} step={1} style={{ maxWidth: 180 }} className={errors.boxSize ? 'error' : ''} />
                    {errors.boxSize && <div className="field-error"><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors.boxSize}</div>}
                  </div>
                )}

                {/* Allowed items — the admin decides what can go in this box */}
                <div className="form-group">
                  <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <FontAwesomeIcon icon={faBoxOpen} style={{ fontSize: 13, color: 'var(--brown)' }} /> Items allowed in this box *
                    <span style={{ fontSize: 11, color: 'var(--text-light)', fontWeight: 400 }}>— tick one or more {catOf(form.boxCategory).name.toLowerCase()} products</span>
                  </label>
                  {plainOf(products, form.boxCategory).length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--text-light)' }}>No {catOf(form.boxCategory).name.toLowerCase()} products yet — add products in this category first.</div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', gap: 12, marginBottom: 8, fontSize: 12 }}>
                        <button type="button" onClick={() => { setForm(f => ({ ...f, allowedProductIds: plainOf(products, f.boxCategory).map(x => x.id) })); setErrors(prev => ({ ...prev, allowedProductIds: '' })) }} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--brown)', fontWeight: 600, cursor: 'pointer', textDecoration: 'underline', fontFamily: 'Poppins,sans-serif' }}>Select all</button>
                        <button type="button" onClick={() => setForm(f => ({ ...f, allowedProductIds: [] }))} style={{ background: 'none', border: 'none', padding: 0, color: 'var(--text-light)', fontWeight: 600, cursor: 'pointer', textDecoration: 'underline', fontFamily: 'Poppins,sans-serif' }}>Clear</button>
                      </div>
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))', gap: 8, maxHeight: 260, overflowY: 'auto', padding: 2 }}>
                        {plainOf(products, form.boxCategory).map(x => {
                          const checked = (form.allowedProductIds || []).includes(x.id)
                          const out     = x.available === false || (typeof x.stock === 'number' && x.stock <= 0)
                          return (
                            <label key={x.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: 8, borderRadius: 8, cursor: 'pointer', border: checked ? '1.5px solid var(--brown)' : '1.5px solid var(--border)', background: checked ? 'var(--cream)' : 'white', fontSize: 12, fontWeight: 600 }}>
                              <input type="checkbox" checked={checked} onChange={() => { toggleId('allowedProductIds', x.id); setErrors(prev => ({ ...prev, allowedProductIds: '' })) }} style={{ width: 'auto', margin: 0 }} />
                              {x.imageUrl
                                ? <img src={x.imageUrl} alt="" loading="lazy" style={{ width: 32, height: 32, objectFit: 'cover', borderRadius: 6, flexShrink: 0 }} />
                                : <span style={{ width: 32, height: 32, borderRadius: 6, background: 'var(--cream)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}><FontAwesomeIcon icon={categoryIcon(x.category)} style={{ fontSize: 14, color: 'var(--brown-light)' }} /></span>}
                              <span style={{ lineHeight: 1.3 }}>
                                {x.name}
                                {out && <span style={{ display: 'block', fontSize: 10, color: '#C62828', fontWeight: 500 }}>hidden / out of stock</span>}
                              </span>
                            </label>
                          )
                        })}
                      </div>
                    </>
                  )}
                  {errors.allowedProductIds && <div className="field-error"><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors.allowedProductIds}</div>}
                </div>

                {/* Info hint */}
                <div style={{ background: 'var(--cream)', borderRadius: 'var(--radius-sm)', padding: '10px 14px', fontSize: 13, color: 'var(--text-light)', marginBottom: 18, display: 'flex', alignItems: 'center', gap: 7 }}>
                  <FontAwesomeIcon icon={faBoxOpen} style={{ fontSize: 13, color: 'var(--brown-light)', flexShrink: 0 }} />
                  {(form.allowedProductIds || []).length === 1
                    ? (isBoxCounting
                        ? `Only one item allowed — the box is pre-filled with ${form.boxSize || '?'} × ${products.find(x => x.id === form.allowedProductIds[0])?.name || 'it'}; the customer just adds it to the cart.`
                        : `Only one item allowed — it's pre-selected; the customer just adds it to the cart.`)
                    : isBoxCounting
                      ? `Customer picks exactly ${form.boxSize || '?'} pieces from the ticked items (repeats allowed).`
                      : `Customer picks exactly one of the ticked items.`}
                  {' '}Only visible, in-stock items are offered.
                </div>
              </>
            ) : formType === 'bite' ? (
              <>
                <div className="form-row">
                  <div className="form-group">
                    <label className="form-label">Price (EGP) *</label>
                    <input type="number" placeholder="120" value={form.price} onChange={set('price')} min={1} className={errors.price ? 'error' : ''} />
                    {errors.price && <div className="field-error"><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors.price}</div>}
                  </div>
                  <div className="form-group">
                    <label className="form-label">Category *</label>
                    <select value={form.biteCategory} onChange={setBiteCategory}>
                      {[...biteCats, ...(form.biteCategory && !biteCats.some(c => c.slug === form.biteCategory) ? [catOf(form.biteCategory)] : [])]
                        .map(c => <option key={c.slug} value={c.slug}>{optionLabel(c)}</option>)}
                    </select>
                    <div style={{ fontSize: 11, color: 'var(--text-light)', marginTop: 4 }}>Bites need a category that allows flavors (the customer picks one).</div>
                  </div>
                </div>

                <div className="form-group">
                  <label className="form-label">Piece Count *</label>
                  <input type="number" placeholder="e.g. 4" value={form.pieceCount} onChange={set('pieceCount')} min={1} step={1} style={{ maxWidth: 180 }} className={errors.pieceCount ? 'error' : ''} />
                  {errors.pieceCount && <div className="field-error"><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors.pieceCount}</div>}
                  <div style={{ fontSize: 12, color: 'var(--text-light)', marginTop: 4 }}>How many pieces this bite contains — fixed by you, the customer doesn't pick.</div>
                </div>

                {/* Contents — optional link to existing products */}
                <div className="form-group">
                  <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <FontAwesomeIcon icon={faCookieBite} style={{ fontSize: 13, color: 'var(--brown)' }} /> Contents
                    <span style={{ fontSize: 11, color: 'var(--text-light)', fontWeight: 400 }}>— optional: which {catOf(form.biteCategory).name.toLowerCase()} products it consists of</span>
                  </label>
                  {products.filter(p => !p.type && p.category === form.biteCategory).length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--text-light)' }}>No {catOf(form.biteCategory).name.toLowerCase()} products yet — you can still define the bite by name and description alone.</div>
                  ) : (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {products.filter(p => !p.type && p.category === form.biteCategory).map(p => {
                        const checked = (form.contents || []).some(c => c.id === p.id)
                        return (
                          <button key={p.id} type="button" onClick={() => setForm(f => ({ ...f, contents: checked ? f.contents.filter(c => c.id !== p.id) : [...(f.contents || []), { id: p.id, name: p.name }] }))} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 14px', borderRadius: 50, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'Poppins,sans-serif', transition: 'all 0.2s', border: checked ? '1.5px solid var(--brown)' : '1.5px solid var(--border)', background: checked ? 'var(--brown)' : 'white', color: checked ? 'white' : 'var(--text)' }}>
                            {checked && <FontAwesomeIcon icon={faCircleCheck} style={{ fontSize: 12 }} />}
                            {p.name}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              </>
            ) : (
              <div className={byPackage ? '' : 'form-row'}>
                {!byPackage && <div className="form-group">
                  <label className="form-label">Original Price (EGP) *</label>
                  <input type="number" placeholder="150" value={form.price} onChange={set('price')} min={1} className={errors.price ? 'error' : ''} />
                  {errors.price && <div className="field-error"><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors.price}</div>}
                </div>}
                <div className="form-group">
                  <label className="form-label">Category *</label>
                  <select value={form.category} onChange={set('category')}>
                    {catOptions(form.category).map(c => <option key={c.slug} value={c.slug}>{optionLabel(c)}</option>)}
                  </select>
                </div>
                {byPackage && (
                  <div className="form-group">
                    <label className="form-label">Packages * <span style={{ fontSize: 11, color: 'var(--text-light)', fontWeight: 400 }}>— shown to customers in this order</span></label>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {(form.packages || []).map((r, i) => (
                        <div key={r.id} className="package-row" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <input aria-label={`Package ${i + 1} name`} placeholder="e.g. 10 cups" maxLength={40} value={r.label} onChange={setPackage(i, 'label')} style={{ flex: 2, minWidth: 0, padding: '10px 12px' }} />
                          <input aria-label={`Package ${i + 1} pieces`} type="number" placeholder="Pieces" min={1} step={1} value={r.quantity} onChange={setPackage(i, 'quantity')} style={{ flex: 1, minWidth: 0, padding: '10px 8px' }} />
                          <input aria-label={`Package ${i + 1} price`} type="number" placeholder="EGP" min={1} value={r.price} onChange={setPackage(i, 'price')} style={{ flex: 1, minWidth: 0, padding: '10px 8px' }} />
                          <button type="button" className="btn-icon" title="Move package up" disabled={i === 0} onClick={() => movePackage(i, -1)} style={{ padding: 4, opacity: i === 0 ? 0.25 : 1 }}><FontAwesomeIcon icon={faArrowUp} style={{ fontSize: 12 }} /></button>
                          <button type="button" className="btn-icon" title="Move package down" disabled={i === form.packages.length - 1} onClick={() => movePackage(i, 1)} style={{ padding: 4, opacity: i === form.packages.length - 1 ? 0.25 : 1 }}><FontAwesomeIcon icon={faArrowDown} style={{ fontSize: 12 }} /></button>
                          <button type="button" className="btn-icon delete" title="Remove package" disabled={form.packages.length === 1} onClick={() => setPackages(rows => rows.filter(x => x.id !== r.id))} style={{ padding: 4, opacity: form.packages.length === 1 ? 0.25 : 1 }}><FontAwesomeIcon icon={faTrash} style={{ fontSize: 12 }} /></button>
                        </div>
                      ))}
                    </div>
                    {errors.packages && <div className="field-error"><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors.packages}</div>}
                    <button type="button" className="btn btn-outline btn-sm" style={{ marginTop: 10 }} onClick={() => setPackages(rows => [...rows, newPackageRow()])}>+ Add package</button>
                  </div>
                )}
              </div>
            )}

            {/* Shared: Stock */}
            <div className="form-group">
              <label className="form-label">Stock Quantity</label>
              <input type="number" placeholder="Leave empty for unlimited" value={form.stock} onChange={set('stock')} min={0} step={1} style={{ maxWidth: 220 }} className={errors.stock ? 'error' : ''} />
              {errors.stock && <div className="field-error"><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors.stock}</div>}
              <div style={{ fontSize: 12, color: 'var(--text-light)', marginTop: 4 }}>{byPackage ? 'Counts packages sold, not pieces. ' : ''}Set to 0 to mark as out of stock. Leave empty for unlimited.</div>
            </div>

            {/* Flavors — plain products only (boxes have their own picker; bite customers
                choose ONE flavor from the flavors list when adding to cart) */}
            {formType === 'product' && formCat.allowsFlavors && (
                <div className="form-group">
                  <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <FontAwesomeIcon icon={faIceCream} style={{ fontSize: 13, color: 'var(--brown)' }} /> {flavorLabelOf(formCat)}s
                    <span style={{ fontSize: 11, color: 'var(--text-light)', fontWeight: 400 }}>{byPackage ? '— the customer splits the package between these; none ticked = no choice' : '— shown on the product card'}</span>
                  </label>
                  {allFlavors.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--text-light)' }}>No flavors yet — add them in the Flavors section first.</div>
                  ) : (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {allFlavors.map(f => {
                        const checked = (form.flavorIds || []).includes(f.id)
                        return (
                          <button key={f.id} type="button" onClick={() => toggleId('flavorIds', f.id)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 14px', borderRadius: 50, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'Poppins,sans-serif', transition: 'all 0.2s', border: checked ? '1.5px solid var(--brown)' : '1.5px solid var(--border)', background: checked ? 'var(--brown)' : 'white', color: checked ? 'white' : 'var(--text)', opacity: f.active === false ? 0.55 : 1 }}>
                            {checked && <FontAwesomeIcon icon={faCircleCheck} style={{ fontSize: 12 }} />}
                            {f.name}{f.active === false ? ' (inactive)' : ''}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
            )}

            {/* Extras — products and bites, only when the category allows them */}
            {formType !== 'box' && !byPackage && formCat.allowsExtras && (
                <div className="form-group">
                  <label className="form-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <FontAwesomeIcon icon={faJarWheat} style={{ fontSize: 13, color: 'var(--brown)' }} /> Available Extras
                    <span style={{ fontSize: 11, color: 'var(--text-light)', fontWeight: 400 }}>— optional paid add-ons the customer can pick</span>
                  </label>
                  {allExtras.length === 0 ? (
                    <div style={{ fontSize: 12, color: 'var(--text-light)' }}>No extras yet — add them in the Extras section first.</div>
                  ) : (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      {allExtras.map(x => {
                        const checked = (form.extraIds || []).includes(x.id)
                        return (
                          <button key={x.id} type="button" onClick={() => toggleId('extraIds', x.id)} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '7px 14px', borderRadius: 50, fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'Poppins,sans-serif', transition: 'all 0.2s', border: checked ? '1.5px solid var(--brown)' : '1.5px solid var(--border)', background: checked ? 'var(--brown)' : 'white', color: checked ? 'white' : 'var(--text)', opacity: x.active === false ? 0.55 : 1 }}>
                            {checked && <FontAwesomeIcon icon={faCircleCheck} style={{ fontSize: 12 }} />}
                            {x.name} (+{x.price} EGP){x.active === false ? ' (inactive)' : ''}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
            )}

            {/* Sale toggle (packages have their own prices) */}
            {!byPackage && <div style={{ background: form.onSale ? '#FFF8E7' : 'var(--cream)', borderRadius: 'var(--radius-sm)', padding: 18, marginBottom: 22, border: form.onSale ? '1.5px solid #FFD700' : '1.5px solid var(--border)' }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: form.onSale ? 16 : 0 }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--brown-dark)', display: 'flex', alignItems: 'center', gap: 6 }}>
                    <FontAwesomeIcon icon={faTag} style={{ fontSize: 14 }} /> Sale Price
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-light)', marginTop: 2 }}>Show discounted price to customers</div>
                </div>
                <button type="button" onClick={() => setForm({ ...form, onSale: !form.onSale, salePrice: '' })} style={{ background: form.onSale ? '#e53935' : 'var(--brown)', color: 'white', border: 'none', borderRadius: 50, padding: '8px 20px', fontSize: 12, fontWeight: 600, cursor: 'pointer', fontFamily: 'Poppins,sans-serif', transition: 'all 0.2s' }}>
                  {form.onSale ? 'Remove Sale' : '+ Add Sale'}
                </button>
              </div>
              {form.onSale && (
                <div>
                  <label className="form-label">Sale Price (EGP) *</label>
                  <input type="number" placeholder={`Less than ${form.price || '...'} EGP`} value={form.salePrice} onChange={set('salePrice')} min={1} className={errors.salePrice ? 'error' : ''} style={{ background: 'white' }} />
                  {errors.salePrice && <div className="field-error"><FontAwesomeIcon icon={faTriangleExclamation} style={{ fontSize: 12 }} /> {errors.salePrice}</div>}
                  {form.salePrice && form.price && Number(form.salePrice) < Number(form.price) && (
                    <div style={{ marginTop: 8, fontSize: 13, color: '#2E7D32', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 5 }}>
                      <FontAwesomeIcon icon={faCircleCheck} style={{ fontSize: 13 }} /> Discount: {Math.round((1 - form.salePrice / form.price) * 100)}% off
                    </div>
                  )}
                </div>
              )}
            </div>}

            {/* Shared: Image */}
            <div className="form-group">
              <label className="form-label">Image</label>
              <label className="upload-area-v2" style={{ display: 'block', cursor: 'pointer' }}>
                <input type="file" accept="image/*" onChange={handleImg} style={{ display: 'none' }} />
                {imgPreview
                  ? <img src={imgPreview} alt="preview" style={{ maxWidth: '100%', maxHeight: 180, borderRadius: 8 }} />
                  : <div className="upload-placeholder">
                      <div className="upload-icon"><FontAwesomeIcon icon={faCamera} style={{ fontSize: 40, color: 'var(--brown-light)' }} /></div>
                      <p className="upload-text">Click to upload image</p>
                      <p className="upload-hint">Max 5MB</p>
                    </div>
                }
              </label>
              {uploadProgress > 0 && uploadProgress < 100 && (
                <div style={{ marginTop: 8 }}>
                  <div style={{ background: 'var(--border)', borderRadius: 4, height: 6, overflow: 'hidden' }}>
                    <div style={{ background: 'var(--brown)', height: '100%', width: `${uploadProgress}%`, transition: 'width 0.3s ease' }} />
                  </div>
                  <p style={{ fontSize: 12, color: 'var(--text-light)', marginTop: 4 }}>Uploading... {uploadProgress}%</p>
                </div>
              )}
            </div>

            {/* Shared: Availability + isNew */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 28 }}>
              <button type="button" onClick={() => setForm({ ...form, available: !form.available })} style={{ background: form.available ? 'var(--brown)' : 'var(--border)', border: 'none', borderRadius: 50, padding: '9px 22px', color: form.available ? 'white' : 'var(--text-light)', fontWeight: 600, cursor: 'pointer', fontSize: 13, fontFamily: 'Poppins,sans-serif', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {form.available
                  ? <><FontAwesomeIcon icon={faCircleCheck} style={{ fontSize: 14 }} /> Visible to customers</>
                  : <><FontAwesomeIcon icon={faCircleXmark} style={{ fontSize: 14 }} /> Hidden</>}
              </button>
              <button type="button" onClick={() => setForm({ ...form, isNew: !form.isNew })} style={{ background: form.isNew ? 'linear-gradient(135deg,#5B3121,#8B4513)' : 'var(--border)', border: 'none', borderRadius: 50, padding: '9px 22px', color: form.isNew ? 'var(--pink)' : 'var(--text-light)', fontWeight: 700, cursor: 'pointer', fontSize: 12, fontFamily: 'Poppins,sans-serif', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                {form.isNew ? <><FontAwesomeIcon icon={faWandMagicSparkles} style={{ fontSize: 13 }} /> NEW Item</> : '+ Mark as New'}
              </button>
            </div>

            <div style={{ display: 'flex', gap: 12 }}>
              <button className="btn btn-primary" onClick={handleSave} disabled={saving} style={{ flex: 1 }}>
                {saving ? 'Saving...' : editing ? 'Save Changes' : formType === 'box' ? 'Add Box' : formType === 'bite' ? 'Add Bite' : 'Add Product'}
              </button>
              <button className="btn btn-outline" onClick={() => setModal(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
