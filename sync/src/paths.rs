use std::path::PathBuf;

/// The directory the index state lives under, `~/.continue`.
#[cfg(not(test))]
pub fn continue_dir() -> PathBuf {
    let mut path = dirs::home_dir().unwrap();
    path.push(".continue");
    path
}

/// In tests the directory is the one the running test holds, so no test reads or writes the real `~/.continue`.
#[cfg(test)]
pub fn continue_dir() -> PathBuf {
    test_home::current().expect("this test touches the index directory, so it must hold a TestHome")
}

#[cfg(test)]
pub use test_home::TestHome;

#[cfg(test)]
mod test_home {
    use std::cell::RefCell;
    use std::path::PathBuf;

    thread_local! {
        static CURRENT: RefCell<Option<PathBuf>> = const { RefCell::new(None) };
    }

    pub fn current() -> Option<PathBuf> {
        CURRENT.with(|current| current.borrow().clone())
    }

    /// An empty `.continue` directory for one test. Each test runs on its own thread, so tests cannot see each other's state, and the directory is removed when the guard drops.
    pub struct TestHome {
        dir: tempfile::TempDir,
    }

    impl TestHome {
        pub fn new() -> Self {
            let dir = tempfile::tempdir().expect("Failed to create temp dir");
            let previous =
                CURRENT.with(|current| current.replace(Some(dir.path().join(".continue"))));
            assert!(previous.is_none(), "a test holds one TestHome at a time");
            Self { dir }
        }

        pub fn continue_dir(&self) -> PathBuf {
            self.dir.path().join(".continue")
        }
    }

    impl Drop for TestHome {
        fn drop(&mut self) {
            CURRENT.with(|current| current.replace(None));
        }
    }
}
