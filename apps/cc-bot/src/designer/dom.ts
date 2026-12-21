export const get = (id: string) => document.getElementById(id)!

export function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '', className = '') {
  const element = document.createElement(tag)
  element.textContent = text
  element.className = className
  return element
}

export function download(filename: string, value: string) {
  const link = node('a')
  link.download = filename
  link.href = URL.createObjectURL(new Blob([value], { type: 'application/json' }))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 1000)
}
