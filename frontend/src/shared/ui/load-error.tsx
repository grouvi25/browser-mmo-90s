/** Список не загрузился. Не «пусто»: иначе при сбое связи кажется, что вещи пропали. */
export function LoadError({ text, query }: { text: string; query: { refetch: () => unknown; isFetching: boolean } }) {
  return (
    <div className="alert alert-error" role="alert">
      {text} Проверьте связь и попробуйте ещё раз.{' '}
      <button type="button" className="btn btn-sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
        {query.isFetching ? 'Загружаем…' : 'Повторить'}
      </button>
    </div>
  )
}
