import { useEffect, useState } from 'react'
import { collection, getDocs, query, where, orderBy, limit, getCountFromServer, getAggregateFromServer, sum } from 'firebase/firestore'
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome'
import { faBagShopping, faArrowTrendUp, faClock, faCookieBite } from '@fortawesome/free-solid-svg-icons'
import { db } from '../../firebase/config.jsx'
import { InlineLoader } from '../../components/Loader.jsx'

const STATUS_LABELS = {
  pending_deposit:  'Awaiting Deposit',
  pending_approval: 'Pending Approval',
  confirmed:        'Confirmed',
  preparing:        'Preparing',
  delivered:        'Delivered',
  cancelled:        'Cancelled',
}

export default function AdminDashboard() {
  const [stats, setStats]         = useState({ orders: 0, revenue: 0, pending: 0, products: 0 })
  const [recentOrders, setRecent] = useState([])
  const [loading, setLoading]     = useState(true)

  useEffect(() => {
    async function load() {
      try {
        // Server-side aggregation: counts/sums cost ~1 read per 1,000 orders instead of
        // downloading every order and product on each dashboard visit.
        const ordersCol = collection(db, 'orders')
        const [total, revenueAgg, pending, products, recent] = await Promise.all([
          getCountFromServer(ordersCol),
          getAggregateFromServer(query(ordersCol, where('status', '!=', 'cancelled')), { revenue: sum('total') }),
          getCountFromServer(query(ordersCol, where('status', 'in', ['pending_approval', 'pending_payment']))),
          getCountFromServer(collection(db, 'products')),
          getDocs(query(ordersCol, orderBy('createdAt', 'desc'), limit(5))),
        ])

        setStats({
          orders:   total.data().count,
          revenue:  revenueAgg.data().revenue || 0,
          pending:  pending.data().count,
          products: products.data().count,
        })
        setRecent(recent.docs.map(d => ({ id: d.id, ...d.data() })))
      } catch (err) { console.error(err) }
      setLoading(false)
    }
    load()
  }, [])

  if (loading) return <InlineLoader text="Loading dashboard..." />

  const statCards = [
    { icon: faBagShopping,  value: stats.orders,                   label: 'Total Orders' },
    { icon: faArrowTrendUp, value: stats.revenue.toLocaleString(), label: 'Revenue (EGP)' },
    { icon: faClock,        value: stats.pending,                  label: 'Pending Approval' },
    { icon: faCookieBite,   value: stats.products,                 label: 'Products' },
  ]

  return (
    <>
      <h2 className="admin-page-title">Dashboard</h2>

      <div className="stats-grid">
        {statCards.map(({ icon, value, label }) => (
          <div className="stat-card" key={label}>
            <div className="stat-icon"><FontAwesomeIcon icon={icon} style={{ fontSize: 28, color: 'var(--brown)' }} /></div>
            <div className="stat-value">{value}</div>
            <div className="stat-label">{label}</div>
          </div>
        ))}
      </div>

      <h3 style={{ color: 'var(--brown-dark)', marginBottom: 16 }}>Recent Orders</h3>
      <div className="admin-table-wrapper">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Order ID</th>
              <th>Customer</th>
              <th>City</th>
              <th>Total</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {recentOrders.map(o => (
              <tr key={o.id}>
                <td style={{ fontFamily: 'monospace' }}>#{o.id.slice(0, 8).toUpperCase()}</td>
                <td>{o.userInfo?.name || 'Guest'}</td>
                <td style={{ textTransform: 'capitalize' }}>{o.userInfo?.city || '—'}</td>
                <td style={{ fontWeight: 600 }}>{o.total} EGP</td>
                <td><span className={`status-badge status-${o.status}`}>{STATUS_LABELS[o.status] || o.status}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
