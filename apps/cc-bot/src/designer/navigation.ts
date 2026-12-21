import { get } from './dom.ts'

const drawer = get('drawer') as HTMLDialogElement
const navigation = get('navigation')
const compact = matchMedia('(max-width: 900px)')

export function closeMenu() {
  if (drawer.open) drawer.close()
}

export function setupMenu() {
  const menu = get('menu')
  const close = get('close-menu')
  const sidebar = get('sidebar')
  function positionMenu() {
    // Toggle visibility here so CSS cannot discard focus before the media query event.
    const focused = document.activeElement
    const restore = focused === menu || navigation.contains(focused)
    closeMenu()
    menu.hidden = close.hidden = !compact.matches
    sidebar.hidden = compact.matches
    if (compact.matches) {
      drawer.append(navigation)
      if (restore) menu.focus()
    } else {
      sidebar.append(navigation)
      if (restore) navigation.querySelector<HTMLButtonElement>('button[aria-current]')?.focus()
    }
  }
  positionMenu()
  compact.onchange = positionMenu
  menu.onclick = () => {
    drawer.showModal()
    close.focus()
  }
  close.onclick = closeMenu
  drawer.onclick = event => {
    if (event.target === drawer && event.clientX >= drawer.getBoundingClientRect().right) closeMenu()
  }
}
