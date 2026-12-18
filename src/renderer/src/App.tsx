import { useEffect } from 'react';
import { BookshelfPage } from './pages/BookshelfPage';
import { ReviewPage } from './pages/ReviewPage';
import { useApp } from './store';
import { IconCheck } from './components/Icons';

function Splash({ error }: { error?: string | null }) {
  return (
    <div className={`splash${error ? ' error' : ''}`}>
      <div className="brand-mark">校</div>
      <h1>校阅</h1>
      {error ? (
        <p>{error}</p>
      ) : (
        <>
          <div className="spinner" />
          <p>正在整理书架…</p>
        </>
      )}
    </div>
  );
}

function Notice({ inReview }: { inReview: boolean }) {
  const notice = useApp((state) => state.notice);
  const noticeSub = useApp((state) => state.noticeSub);
  if (!notice) return null;
  return (
    <div className={`app-toast${inReview ? ' in-review' : ''}`} role="status" data-testid="notice">
      <span className="ok">
        <IconCheck />
      </span>
      <div>
        <div className="t-main">{notice}</div>
        <div className="t-sub">{noticeSub ?? '书库监听中 · 无需手动刷新'}</div>
      </div>
    </div>
  );
}

export default function App() {
  const ready = useApp((state) => state.ready);
  const bootError = useApp((state) => state.bootError);
  const activeBookId = useApp((state) => state.activeBookId);
  const init = useApp((state) => state.init);

  useEffect(() => {
    void init();
  }, [init]);

  if (!ready) return <Splash />;
  if (bootError) return <Splash error={`启动失败：${bootError}`} />;

  return (
    <>
      {activeBookId ? <ReviewPage /> : <BookshelfPage />}
      <Notice inReview={!!activeBookId} />
    </>
  );
}
