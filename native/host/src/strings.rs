// Strings, as the library represents them: see src/ark/wasm/library.ts.
// © Reuben Thomas 2027
// Released under the GPL version 3, or (at your option) any later version.

use unicode_segmentation::UnicodeSegmentation;
use wasmtime::{
    AnyRef, ArrayRef, ArrayRefPre, ArrayType, AsContextMut, ExternRef, FieldType, Finality, HeapType, Mutability,
    RefType, Result, Rooted, StorageType, Store, StructRef, StructRefPre, StructType, Val, ValType, bail,
};

use crate::State;

// The types of a string and its bytes.
pub struct StringTypes {
    string_type: StructType,
    bytes: ArrayRefPre,
    string: StructRefPre,
}

impl StringTypes {
    pub fn new(store: &mut Store<State>) -> Result<Self> {
        let engine = store.engine().clone();
        let bytes = ArrayType::new(&engine, FieldType::new(Mutability::Var, StorageType::I8));
        let bytes_ref = ValType::Ref(RefType::new(true, HeapType::ConcreteArray(bytes.clone())));
        // It must be exactly the library's type, which our assembler makes non-final.
        let string = StructType::with_finality_and_supertype(
            &engine,
            Finality::NonFinal,
            None,
            [
                FieldType::new(Mutability::Const, StorageType::ValType(bytes_ref)),
                FieldType::new(Mutability::Var, StorageType::ValType(ValType::I32)),
            ],
        )?;
        Ok(StringTypes {
            bytes: ArrayRefPre::new(&mut *store, bytes),
            string: StructRefPre::new(store, string.clone()),
            string_type: string,
        })
    }
}

pub fn new_string(mut store: impl AsContextMut<Data = State>, s: &str) -> Result<Rooted<ExternRef>> {
    let mut store = store.as_context_mut();
    let types = store.data().string_types();
    let bytes = ArrayRef::new_from_i8_slice(&mut store, &types.bytes, s.as_bytes())?;
    // The number of characters is not yet known.
    let string = StructRef::new(&mut store, &types.string, &[bytes.into(), Val::I32(-1)])?;
    ExternRef::convert_any(&mut store, string.to_anyref())
}

// The contents of a value, if it is a string.
pub fn to_string(mut store: impl AsContextMut<Data = State>, val: Rooted<AnyRef>) -> Result<Option<String>> {
    let mut store = store.as_context_mut();
    let Some(string) = val.as_struct(&store)? else { return Ok(None) };
    let types = store.data().string_types();
    if !string.matches_ty(&store, &types.string_type)? {
        return Ok(None);
    }
    let Val::AnyRef(Some(bytes)) = string.field(&mut store, 0)? else { bail!("Invalid string") };
    let bytes = bytes.unwrap_array(&store)?;
    let mut contents = vec![0; bytes.len(&store)? as usize];
    bytes.copy_to_i8_slice(&mut store, &mut contents)?;
    Ok(Some(String::from_utf8(contents)?))
}

// The contents of an argument that is a string.
pub fn string_arg(mut store: impl AsContextMut<Data = State>, val: Option<Rooted<ExternRef>>) -> Result<String> {
    let Some(val) = val else { bail!("Missing string") };
    let any = AnyRef::convert_extern(&mut store, val)?;
    let Some(string) = to_string(store, any)? else { bail!("Invalid string") };
    Ok(string)
}

// A character is what a reader sees as one: an extended grapheme cluster, as
// defined by Unicode.
pub fn count_characters(s: &str) -> usize {
    s.graphemes(true).count()
}
