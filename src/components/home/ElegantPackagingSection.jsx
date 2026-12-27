// "Elegant Packaging / Gift-Ready, Every Time" Home section (3 cards + the
// "Signature touch / Every detail, perfected" banner). Moved out of Home.jsx unchanged.
// CURRENTLY HIDDEN — not rendered on the Home page. To show it again, uncomment the
// <ElegantPackagingSection /> line (and its import) in src/pages/Home.jsx.
import Reveal from '../Reveal.jsx'
import choco2 from '../../assets/brand/download (2).png'
import packaging1 from '../../assets/brand/packaging-1.jpg'
import packaging2 from '../../assets/brand/packaging-2.jpg'

export default function ElegantPackagingSection() {
  return (
    <section className="section" style={{ background: 'var(--white)' }}>
      <Reveal style={{ textAlign: 'center', marginBottom: 56 }}>
        <p className="section-label">Elegant Packaging</p>
        <h2 className="section-title">Gift-Ready, Every Time</h2>
        <p className="section-sub">
          Every order arrives beautifully boxed in our signature Melted packaging — handcrafted, premium, and ready to gift straight from your door.
        </p>
      </Reveal>

      {/* Main 3-column layout */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
        gap: 24,
        maxWidth: 1100,
        margin: '0 auto',
      }}>
        {/* packaging-1 photo */}
        <Reveal>
          <div
            style={{
              borderRadius: 'var(--radius)',
              overflow: 'hidden',
              boxShadow: 'var(--shadow)',
              height: 400,
              transition: 'box-shadow 0.3s ease',
            }}
            onMouseEnter={e => {
              e.currentTarget.style.boxShadow = 'var(--shadow-hover)'
              const im = e.currentTarget.querySelector('img')
              if (im) im.style.transform = 'scale(1.05)'
            }}
            onMouseLeave={e => {
              e.currentTarget.style.boxShadow = 'var(--shadow)'
              const im = e.currentTarget.querySelector('img')
              if (im) im.style.transform = ''
            }}
          >
            <img
              src={packaging1}
              alt="Melted Egypt signature gift box packaging"
              loading="lazy"
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', transition: 'transform 0.5s ease' }}
            />
          </div>
        </Reveal>

        {/* Copy card */}
        <Reveal delay={0.15}>
          <div style={{
            background: 'var(--brown)',
            borderRadius: 'var(--radius)',
            padding: '44px 36px',
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            height: 400,
          }}>
            <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: 3, color: 'var(--pink)', textTransform: 'uppercase', marginBottom: 16 }}>Premium Gifting</p>
            <h3 style={{ fontFamily: "'Playfair Display',serif", color: 'white', fontSize: 26, lineHeight: 1.35, marginBottom: 18 }}>
              Every box tells a story
            </h3>
            <p style={{ color: 'rgba(255,255,255,0.78)', fontSize: 15, lineHeight: 1.85, marginBottom: 28 }}>
              Our gift boxes are designed to impress before the first bite. Sturdy, beautiful, and fully branded — Melted packaging turns every order into a memorable moment.
            </p>
            {/* <button
              className="btn btn-pink"
              onClick={() => navigate('/shop')}
              style={{ alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: 8 }}
            >
              Shop Gifts <FontAwesomeIcon icon={faGift} style={{ fontSize: 14 }} />
            </button> */}
          </div>
        </Reveal>

        {/* packaging-2 photo */}
        <Reveal delay={0.3}>
          <div
            style={{
              borderRadius: 'var(--radius)',
              overflow: 'hidden',
              boxShadow: 'var(--shadow)',
              height: 400,
              transition: 'box-shadow 0.3s ease',
            }}
            onMouseEnter={e => {
              e.currentTarget.style.boxShadow = 'var(--shadow-hover)'
              const im = e.currentTarget.querySelector('img')
              if (im) im.style.transform = 'scale(1.05)'
            }}
            onMouseLeave={e => {
              e.currentTarget.style.boxShadow = 'var(--shadow)'
              const im = e.currentTarget.querySelector('img')
              if (im) im.style.transform = ''
            }}
          >
            <img
              src={packaging2}
              alt="Melted Egypt premium cookie gift box"
              loading="lazy"
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block', transition: 'transform 0.5s ease' }}
            />
          </div>
        </Reveal>
      </div>

      {/* cat-brownies branded accent strip */}
      <Reveal delay={0.1} style={{ maxWidth: 1100, margin: '24px auto 0' }}>
        <div style={{ borderRadius: 'var(--radius)', overflow: 'hidden', position: 'relative', height: 170, boxShadow: 'var(--shadow-sm)' }}>
          <img
            src={choco2}
            alt="Melted Egypt branded brownies with signature tag"
            loading="lazy"
            style={{width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
          <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(to right, rgba(61,33,21,0.78) 0%, rgba(61,33,21,0.15) 55%, transparent 100%)' }} />
          <div style={{ position: 'absolute', top: '50%', left: 36, transform: 'translateY(-50%)' }}>
            <p style={{ color: 'var(--pink)', fontSize: 11, fontWeight: 700, letterSpacing: 3, textTransform: 'uppercase', marginBottom: 8 }}>Signature Touch</p>
            <p style={{ color: 'white', fontFamily: "'Playfair Display',serif", fontSize: 20, fontStyle: 'italic' }}>Every detail, perfected.</p>
          </div>
        </div>
      </Reveal>
    </section>
  )
}
