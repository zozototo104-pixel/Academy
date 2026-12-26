import { Hourglass } from 'lucide-react'

type Book = { id?: string; title?: string }

export function PendingStudyContent({ progressive, books, message }: { progressive: boolean; books: Book[]; message: string }) {
  const releasedBooks = progressive ? books.filter((book): book is Book & { id: string } => Boolean(book.id)) : []

  return <section data-pending-study className="mt-5 rounded-2xl border border-amber-200 bg-white p-6 text-center text-sm font-bold leading-7 text-slate-600">
    <Hourglass className="mx-auto mb-2 h-8 w-8 text-amber-600" />
    <p className="text-base font-black text-[#0f2b46]">{releasedBooks.length ? 'المنهج قيد التجهيز الأكاديمي' : 'الكتب والوحدات قيد التجهيز'}</p>
    <p className="mt-1">{message}</p>
    {releasedBooks.length > 0 ? (
      <div className="mt-4 text-start">
        <h3 className="font-black text-[#0f2b46]">الكتب المتاحة لدراستك</h3>
        <ul className="mt-2 space-y-2">
          {releasedBooks.map(book => <li key={book.id}>
            <a className="block break-words rounded-lg border px-3 py-2 text-[#0f2b46] underline" href={`/api/books/${encodeURIComponent(book.id)}/download`} target="_blank" rel="noopener noreferrer">
              فتح / تحميل {book.title || 'الكتاب'}
            </a>
          </li>)}
        </ul>
      </div>
    ) : <p className="mt-2 text-xs text-slate-400">سيتم إظهار الكتب، الوحدات، الواجبات والاختبارات هنا فور اعتماد الإدارة للمنهج.</p>}
  </section>
}
